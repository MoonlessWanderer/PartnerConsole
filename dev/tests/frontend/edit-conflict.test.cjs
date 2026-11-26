const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");

const source = fs.readFileSync(path.join(__dirname, "../../../lib/management.ts"), "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;
const context = { exports: {} };
vm.runInNewContext(compiled, context);
const { changedEditFields, editDifferences, reconcileEdit } = context.exports;
const fields = [
  {key:"name",label:"نام"}, {key:"description",label:"توضیحات"},
  {key:"rate",label:"نرخ",numbers:true}, {key:"maxGb",label:"حداکثر حجم",numbers:true},
];
const normalized = v => JSON.parse(JSON.stringify(v));

test("reconciliation leaves nonoverlapping remote and local edits intact and scopes the next patch", () => {
  const base = {name:"محصول",description:"",rate:"1",maxGb:"10"};
  const draft = {...base,name:"نام تازه",maxGb:"12.5"};
  const latest = {...base,rate:"2"};
  const differences = normalized(editDifferences(base,draft,latest,fields));
  assert.deepEqual(differences.map(({field,overlaps})=>[field.key,overlaps]), [["rate",false]]);
  const rebased = reconcileEdit(base,draft,latest,fields,{});
  assert.deepEqual(normalized(rebased), {...latest,name:"نام تازه",maxGb:"12.5"});
  assert.deepEqual(normalized(changedEditFields(latest,rebased,[fields[0],fields[1]])),{name:"نام تازه"});
});

test("explicit choices resolve each overlap and preserve edits in other sections", () => {
  const base = {name:"نام",description:"پایه",rate:"0",maxGb:"10"};
  const draft = {...base,name:"پیش‌نویس",description:"توضیح من",maxGb:"8"};
  const latest = {...base,name:"نام سرور",description:"توضیح سرور"};
  const differences = normalized(editDifferences(base,draft,latest,fields));
  assert.deepEqual(differences.map(({field,overlaps})=>[field.key,overlaps]), [["name",true],["description",true]]);
  assert.deepEqual(normalized(reconcileEdit(base,draft,latest,fields,{name:"draft",description:"latest"})),
    {...latest,name:"پیش‌نویس",maxGb:"8"});
});

test("equivalent decimals are not conflicts and inherited rates differ from zero", () => {
  const base = {name:"نام",description:"",rate:"",maxGb:"10.00"};
  const draft = {...base,rate:"0",maxGb:"010.5"};
  const latest = {...base,rate:"0.00",maxGb:"10.50"};
  const differences = normalized(editDifferences(base,draft,latest,fields));
  assert.deepEqual(differences.map(({field,overlaps,edited})=>[field.key,overlaps,edited]),
    [["rate",false,true],["maxGb",false,true]]);
  assert.deepEqual(normalized(changedEditFields({ ...base,maxGb:"10.0" },base,fields)),{});
  assert.deepEqual(normalized(changedEditFields(base,draft,[fields[2]])),{rate:"0"});
  const wide = editDifferences({...base,rate:"9007199254740992"},{...draft,rate:"9007199254740994"},
    {...latest,rate:"9007199254740993"},[fields[2]]);
  assert.equal(wide[0].overlaps,true);
});
