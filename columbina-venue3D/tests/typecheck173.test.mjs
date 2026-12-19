import {test} from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import {dirname,relative} from 'node:path';
import {fileURLToPath} from 'node:url';

const configPath=fileURLToPath(new URL('../tsconfig.json',import.meta.url));
const projectDir=dirname(configPath);
const config=ts.readConfigFile(configPath,ts.sys.readFile);
assert.ifError(config.error);
const parsed=ts.parseJsonConfigFileContent(config.config,ts.sys,projectDir,{noEmit:true},configPath);
assert.deepEqual(parsed.errors,[],'项目 tsconfig 应可解析');
const program=ts.createProgram(parsed.fileNames,parsed.options);
const diagnostics=ts.getPreEmitDiagnostics(program);

test('应用和 three-core 实际使用的 Three.js 入口均有可解析的类型声明',()=>{
 const imports=new Set();
 for(const file of program.getSourceFiles()){
  if(file.isDeclarationFile)continue;
  for(const node of file.statements){
   if(!ts.isImportDeclaration(node))continue;
   const name=node.moduleSpecifier.text;
   if(!/^three(?:\/|$)/.test(name)||imports.has(name))continue;
   const mod=ts.resolveModuleName(name,file.fileName,parsed.options,ts.sys).resolvedModule;
   assert.ok(mod&&/\.d\.[cm]?ts$/.test(mod.resolvedFileName),`${name} → ${mod?.resolvedFileName}`);
   imports.add(name);
  }
 }
 for(const name of ['three','three/webgpu','three/tsl'])assert.ok(imports.has(name),name);
});

test('全工程严格类型检查不引入未使用声明、隐式 any 或不兼容调用',()=>{
 const errors=diagnostics.map(d=>`${d.file?relative(projectDir,d.file.fileName):'project'} TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText,' ')}`);
 assert.equal(errors.length,0,errors.slice(0,8).join('\n'));
});
