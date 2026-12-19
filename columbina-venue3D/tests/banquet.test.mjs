import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {MeshStandardMaterial,Texture} from 'three/webgpu';
import {normalizeBanquetWood} from '../src/components/venue/banquetMaterials.ts';

function sourceMaterial(){
 const b=readFileSync(new URL('../public/venue/props/table_round.glb',import.meta.url));
 const n=b.readUInt32LE(12);
 return JSON.parse(b.toString('utf8',20,20+n)).materials[0];
}

test('会场圆桌 GLB 自带金属度为默认 1，是整桌白斑的材料来源',()=>{
 const pbr=sourceMaterial().pbrMetallicRoughness;
 assert.equal(pbr.metallicFactor??1,1,'GLB 留空的金属度按默认值加载成整桌金属');
 assert.ok(pbr.metallicRoughnessTexture,'合并的 ORM 贴图会使默认金属表面出现强反射');
 assert.equal(sourceMaterial().emissiveFactor?.some(v=>v>0)??false,false,'白斑不是 GLB 自发光');
});

test('圆桌归一化保留木纹，去除镜面反射、自发光及错误 ORM 通道',()=>{
 const pbr=sourceMaterial().pbrMetallicRoughness;
 const grain=new Texture(),orm=new Texture();
 const wood=new MeshStandardMaterial({metalness:pbr.metallicFactor??1,roughness:pbr.roughnessFactor??1});
 wood.map=grain;wood.emissiveMap=grain;wood.metalnessMap=orm;wood.roughnessMap=orm;wood.emissive.setRGB(1,1,1);wood.emissiveIntensity=.34;
 normalizeBanquetWood(wood);
 assert.equal(wood.map,grain,'保留桌面木纹贴图');
 assert.equal(wood.metalness,0);
 assert.equal(wood.metalnessMap,null);
 assert.equal(wood.roughnessMap,null);
 assert.ok(wood.roughness>=.75);
 assert.equal(wood.emissiveMap,null);
 assert.equal(wood.emissive.getHex(),0);
 assert.equal(wood.emissiveIntensity,0);
});
