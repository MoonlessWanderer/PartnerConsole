"""Start a disposable SQLite+V2lab+production Next app, run selected browser tests.

Use the same local network namespace and fixed loopback ports. No production
configuration, server or credentials are accessed. Build first with
NEXT_PUBLIC_API_BASE=http://127.0.0.1:18741 npm run build.
"""
import argparse
import os
from pathlib import Path
import secrets
import subprocess
import sys
import tempfile
import time
from contextlib import ExitStack
from datetime import timedelta

import httpx

ROOT=Path(__file__).resolve().parents[3]
API='http://127.0.0.1:18741'; WEB='http://127.0.0.1:13741'; LAB='http://127.0.0.1:18788'


def wait_ready(process,url):
    with httpx.Client(trust_env=False,timeout=3) as client:
        until=time.monotonic()+60
        while time.monotonic()<until:
            if process.poll() is not None: raise RuntimeError(f'process exited: {process.returncode}')
            try:
                if client.get(url).status_code==200:return
            except httpx.HTTPError:pass
            time.sleep(.25)
    raise RuntimeError('local service did not start')


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--evidence',required=True,type=Path)
    parser.add_argument('--dev',action='store_true')
    parser.add_argument('--runtime-root',type=Path,help='Optional extracted runtime package to serve instead of working source')
    parser.add_argument('scripts', nargs='+')
    args=parser.parse_args(); evidence=args.evidence.resolve(); evidence.mkdir(parents=True,exist_ok=True)
    runtime=args.runtime_root.resolve() if args.runtime_root else ROOT
    if not os.environ.get('PLAYWRIGHT_MODULE') or not os.environ.get('CHROME'):
        parser.error('PLAYWRIGHT_MODULE and CHROME required')
    admin='review_admin'; admin_password=secrets.token_urlsafe(24); partner='review_partner'; partner_password=secrets.token_urlsafe(24)
    test_env=dict(os.environ)
    test_env.update(PC_WEB=WEB,PC_API=API,PC_LAB=LAB,PC_ADMIN_USER=admin,PC_ADMIN_PASSWORD=admin_password,PC_PARTNER_USER=partner,PC_PARTNER_PASSWORD=partner_password,PC_EVIDENCE=str(evidence))
    with tempfile.TemporaryDirectory(prefix='pc-browser-',dir=ROOT.parent) as work, ExitStack() as cleanup:
        child_env={key:os.environ[key] for key in ('PATH','TMPDIR','TEMP','TMP','SYSTEMROOT') if key in os.environ}
        child_env.update(PYTHONPATH=os.pathsep.join(map(str,(runtime/'backend',ROOT/'dev'))),PYTHONDONTWRITEBYTECODE='1',DATABASE_URL=f'sqlite:///{work}/isolated.db',SECRET_KEY=secrets.token_hex(32),ADMIN_USERNAME=admin,ADMIN_PASSWORD=admin_password,PANEL_PRIVATE_ORIGINS=LAB,CORS_ORIGINS=WEB,API_RATE_LIMIT_PER_MINUTE='1000')
        def start(name,command,cwd,env,url):
            sink=cleanup.enter_context((evidence/f'{name}.log').open('wb'))
            process=subprocess.Popen(command,cwd=cwd,env=env,stdout=sink,stderr=subprocess.STDOUT)
            def stop():
                if process.poll() is None:
                    process.terminate()
                    try:process.wait(timeout=8)
                    except subprocess.TimeoutExpired:process.kill();process.wait(timeout=5)
            cleanup.callback(stop);wait_ready(process,url)
        start('browser-panel',[sys.executable,'-m','uvicorn','v2lab.server:app','--host','127.0.0.1','--port','18788','--no-access-log'],work,child_env,LAB+'/openapi.json')
        start('browser-api',[sys.executable,'-m','uvicorn','app.main:app','--host','127.0.0.1','--port','18741','--no-access-log'],work,child_env,API+'/api/health')
        web_env=dict(os.environ,NEXT_TELEMETRY_DISABLED='1',NEXT_PUBLIC_API_BASE=API)
        start('browser-web',[str(runtime/'node_modules/.bin/next'),'dev' if args.dev else 'start','--hostname','127.0.0.1','--port','13741'],runtime,web_env,WEB)
        with httpx.Client(base_url=API+'/api/',trust_env=False,timeout=20) as client:
            def call(path,body=None,token=None):
                result=client.request('GET' if body is None else 'POST',path,json=body,headers={'Authorization':'Bearer '+token} if token else {})
                if result.status_code!=200:raise RuntimeError(f'fixture endpoint {path} status {result.status_code}')
                return result.json()
            adm=call('admin/auth/login',dict(username=admin,password=admin_password))['access_token']
            panel=call('admin/panels',dict(name='پنل آزمایشی ایزوله',base_url=LAB,secure_path='labsecure',admin_email='admin@panel.test',admin_password='secret'),adm)
            product=call('admin/products',dict(name='محصول آزمون',panel_id=panel['id'],plan_id=7,email_domain='fixture.example.test',price_per_gb=1000,price_per_day=100),adm)['product']
            account=call('admin/partners',dict(username=partner,password=partner_password,display_name='همکار آزمایشی'),adm)
            for body in (dict(asset='toman',amount=100000),dict(asset='gb',amount=3,product_id=product['id']),dict(asset='days',amount=5,product_id=product['id'])):
                quote=call(f'admin/partners/{account["id"]}/adjust/quote',body,adm)
                call(f'admin/partners/{account["id"]}/adjust',dict(body,consent_token=quote['consent_token']),adm)
            token=call('partner/auth/login',dict(username=partner,password=partner_password))['access_token']
            from app.core.timeutil import today_tehran,format_jalali_date
            body=dict(product_id=product['id'],username='review_existing',traffic_cap_gb='4.5',end_date=format_jalali_date(today_tehran()+timedelta(days=15)))
            quote=call('partner/subscriptions/quote',dict(body,action='create'),token)
            sub=call('partner/subscriptions',dict(body,consent_token=quote['consent_token']),token)
            print(f'Fixture ready: product #{product["id"]}, partner #{account["id"]}, subscription #{sub["id"]}; credentials withheld',flush=True)
            test_env.update(PC_PARTNER_ID=str(account['id']),PC_PRODUCT_ID=str(product['id']),PC_SUB_ID=str(sub['id']),PC_PANEL_ID=str(panel['id']))
        outcomes=[]
        for script in args.scripts:
            source=ROOT/'dev/tests/frontend'/script
            if not source.is_file(): raise RuntimeError('Missing test '+script)
            with (evidence/(source.stem+'.log')).open('wb') as sink:
                result=subprocess.run(['node',str(source)],env=test_env,cwd=ROOT,stdout=sink,stderr=subprocess.STDOUT,timeout=300)
            outcomes.append((script,result.returncode)); print(f'{script}: {result.returncode}',flush=True)
        return 1 if any(code!=0 for _,code in outcomes) else 0

if __name__=='__main__':sys.exit(main())
