import { readFileSync } from 'node:fs';
import ts from 'typescript';

// Load the same TS dependency graph in Node, including shared catalog caches.
const urls = new Map();
function moduleUrl(name) {
  if (urls.has(name)) return urls.get(name);
  const source = readFileSync(new URL(`../src/${name}.ts`, import.meta.url), 'utf8');
  const {outputText} = ts.transpileModule(source, {
    compilerOptions: {target:ts.ScriptTarget.ES2020, module:ts.ModuleKind.ESNext}
  });
  const code = outputText.replace(/from ['"]\.\/([\w-]+)['"]/g, (_,dep) => `from ${JSON.stringify(moduleUrl(dep))}`);
  const url = `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`;
  urls.set(name,url);
  return url;
}
export const loadEditor = name => import(moduleUrl(name));

// Isolated command-parser tests only supply the method under test.
export async function parserTools() {
  const tools = await loadEditor('webmcp');
  return {...tools,registerEditorTools: get => tools.registerEditorTools(()=>{
    const methods = get(), scene = methods.getScene?.() ?? {elements:[]};
    return {...methods, draft:{scene},getScene:()=>scene,context:()=>({revision:0}),publish:()=>scene};
  })};
}
