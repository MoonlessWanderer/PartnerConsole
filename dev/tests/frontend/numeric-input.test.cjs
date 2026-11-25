const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const vm=require("node:vm");
const ts=require("typescript");

function load(){
  const source=fs.readFileSync(path.join(__dirname,"../../../components/ui.tsx"),"utf8");
  const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020,jsx:ts.JsxEmit.ReactJSX}}).outputText;
  const runtime={jsx:(type,props)=>({type,props}),jsxs:(type,props)=>({type,props})};
  const modules={react:{useRef:()=>({current:null}),useEffect(){},useId:()=>"numeric-id",isValidElement:v=>!!v?.type,
    cloneElement:(value,props)=>({...value,props:{...value.props,...props}})},"react/jsx-runtime":runtime};
  const context={exports:{},require:name=>modules[name]};
  vm.runInNewContext(js,context);
  return context.exports;
}
const {normalizeNumericInput,numericInputError, NumericInput, Field}=load();
test("localized digits, decimal mark and minus normalize without destroying invalid characters",()=>{
  assert.equal(normalizeNumericInput("−۱۲۳٫٤٥٦"),"-123.456");
  assert.equal(normalizeNumericInput("۰٫000۰۰۱"),"0.000001");
  assert.equal(normalizeNumericInput("۱٬۰۰۰"),"1٬000");
  assert.equal(normalizeNumericInput("12xyz"),"12xyz");
  assert.equal(normalizeNumericInput(""),"");
});
test("decimal scale, positive bounds, signed amounts and exact integer limits",()=>{
  const limits={min:1,max:1000000,step:"0.000001",required:true};
  for(const raw of ["۱","5.125","٩٩٩٩٩٩٫٩٩٩٩٩٩","1000000"])assert.equal(numericInputError(raw,limits),"",raw);
  for(const raw of ["۰٫۹۹۹۹۹۹","1000000.000001","1.0000001","1e2","۱٬۰۰۰","۰x1"," ","NaN","1..2","-",""])assert.notEqual(numericInputError(raw,limits),"",raw);
  assert.equal(numericInputError("",{step:1}),"");
  assert.notEqual(numericInputError(" ",{step:1}),"");
  assert.equal(numericInputError("−۱۲٫۵",{step:"0.000001",required:true}),"");
  assert.notEqual(numericInputError("−۱۲٫۵",{step:"1",required:true}),"");
  const money={min:"0",max:"9223372036854775807",step:"1"};
  assert.equal(numericInputError("9223372036854775807",money),"");
  assert.notEqual(numericInputError("9223372036854775808",money),"");
});
test("numeric control forwards normalized text, never erases invalid input, and shares accessible label",()=>{
  let observed,validity;
  const input=NumericInput({value:"۱٫۲۳",required:true,step:"0.000001",onChange:event=>{observed=event.target.value;}});
  assert.equal(input.props.type,"text");
  assert.equal(input.props.inputMode,"decimal");
  assert.equal(input.props.value,"1.23");
  const change=value=>{
    const target={value,setCustomValidity:message=>{validity=message;}};
    input.props.onChange({currentTarget:target,target});
  };
  change("۵٫۱۲۵");
  assert.equal(observed,"5.125");assert.equal(validity,"");
  change("bad");
  assert.equal(observed,"bad");assert.notEqual(validity,"");
  const field=Field({label:"حجم",children:{type:NumericInput,props:{}}});
  const [label,control]=field.props.children;
  assert.equal(label.type,"label");
  assert.equal(label.props.htmlFor,control.props.id);
});
