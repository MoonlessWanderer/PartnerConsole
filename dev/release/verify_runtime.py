#!/usr/bin/env python3
"""Check the runtime manifest in the working tree without publishing/deploying.

The builder separately checks every selected file against an exact Git commit.
This check catches runtime source omissions before that commit is created.
"""
import ast
import importlib.util
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
RUNTIME_TREES = ("app", "backend/app", "backend/alembic", "components", "lib", "public", "scripts", "config", "deploy")
NON_RUNTIME_PARTS = {"dev", "tests", "data", "logs", "runtime", "backups", "node_modules", "__pycache__", ".next", ".venv"}
LOCAL_IMPORT = re.compile(r"(?:\bfrom\s*|\bimport\s*|\b(?:import|require)\(\s*)['\"]((?:@/|\./|\.\./)[^'\"]+)['\"]")
PUBLIC_ASSET = re.compile(r"['\"](/(?:(?:fonts|icons)/[^'\"]+|offline\.html|sw\.js|manifest(?:-admin)?\.webmanifest))['\"]")
EXTENSIONS = (".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".json", ".css")


def runtime_tree_files():
    for tree in RUNTIME_TREES:
        for path in (ROOT / tree).rglob("*"):
            if not path.is_file():
                continue
            relative = path.relative_to(ROOT)
            if (relative.parts[:2] in (("app", "design"), ("deploy", "generated"))
                    or set(relative.parts) & NON_RUNTIME_PARTS
                    or relative.suffix in {".pyc", ".tmp"}
                    or relative.name in {"api.env", "web.env"}):
                continue
            yield relative.as_posix()


def python_imports(relative):
    path = ROOT / relative
    parts = Path(relative).parts
    package_parts = list(parts[1:-1]) if parts[:2] == ("backend", "app") else []
    package = ".".join(package_parts)
    for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"), filename=relative)):
        if isinstance(node, ast.Import):
            yield from (alias.name for alias in node.names)
        elif isinstance(node, ast.ImportFrom):
            if node.level:
                if not package:
                    continue
                imported = importlib.util.resolve_name("." * node.level + (node.module or ""), package)
            else:
                imported = node.module or ""
            yield imported
            for alias in node.names:
                candidate = imported + "." + alias.name
                if candidate.startswith("app.") and any(p.is_file() for p in python_paths(candidate)):
                    yield candidate


def python_paths(module):
    path = ROOT / "backend" / module.replace(".", "/")
    return (path.with_suffix(".py"), path / "__init__.py")


def js_paths(relative, imported):
    if imported.startswith("@/"):
        path = ROOT / imported[2:]
    else:
        path = (ROOT / relative).parent / imported
    result = [path.resolve()]
    if not path.suffix:
        result.extend(path.with_suffix(ext).resolve() for ext in EXTENSIONS)
        result.extend((path / ("index" + ext)).resolve() for ext in EXTENSIONS)
    return result


def verify():
    entries = (ROOT / "dev/release/runtime-files.txt").read_text(encoding="utf-8").splitlines()
    manifest = set(entries)
    errors = []
    if not entries or entries != sorted(manifest):
        errors.append("manifest is not nonempty, sorted and unique")
    for item in entries:
        path = Path(item)
        if (path.is_absolute() or ".." in path.parts or set(path.parts) & NON_RUNTIME_PARTS
                or path.parts[:2] in (("app", "design"), ("deploy", "generated"))
                or item in {"PACKAGE.json", "config/api.env", "config/web.env", "partnerconsole.sh"}
                or not (ROOT / path).is_file() or (ROOT / path).is_symlink()):
            errors.append(f"invalid or missing manifest path: {item}")
    runtime_files = set(runtime_tree_files())
    errors.extend(f"runtime tree omitted: {item}" for item in sorted(runtime_files - manifest))
    py_checks = js_checks = assets = 0
    for item in entries:
        path = ROOT / item
        if not path.is_file():
            continue
        if path.suffix == ".py":
            for module in python_imports(item):
                if module != "app" and not module.startswith("app."):
                    continue
                py_checks += 1
                if not any(p.relative_to(ROOT).as_posix() in manifest for p in python_paths(module)):
                    errors.append(f"local Python import omitted: {item}: {module}")
        if path.suffix in {".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".css"}:
            source = path.read_text(encoding="utf-8")
            for imported in LOCAL_IMPORT.findall(source):
                js_checks += 1
                candidates = [p.relative_to(ROOT).as_posix() for p in js_paths(item, imported) if p.is_relative_to(ROOT)]
                if not manifest.intersection(candidates):
                    errors.append(f"local frontend import omitted: {item}: {imported}")
            for asset in PUBLIC_ASSET.findall(source):
                assets += 1
                if "public" + asset not in manifest:
                    errors.append(f"public asset omitted: {item}: {asset}")
        if path.suffix == ".webmanifest":
            data = json.loads(path.read_text(encoding="utf-8"))
            for icon in data.get("icons", []):
                assets += 1
                if "public" + icon["src"] not in manifest:
                    errors.append(f"manifest icon omitted: {item}: {icon['src']}")
    print(f"Runtime manifest: {len(entries)} entries; {len(runtime_files)} files in runtime trees")
    print(f"Local imports checked: {py_checks} Python, {js_checks} frontend; {assets} public asset references")
    if errors:
        for error in errors:
            print("FAIL", error)
        raise SystemExit(1)
    print("PASS: runtime tree, local imports, manifest icons and public asset references are covered")


if __name__ == "__main__":
    verify()
