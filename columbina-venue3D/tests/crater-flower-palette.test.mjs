import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(
    new URL('../src/components/flower/FlowerClusters.tsx', import.meta.url),
    'utf8',
);

test('月坑花海主路径恢复 V00 buildField，不导入或应用野花染色', () => {
    assert.doesNotMatch(src, /paintWildflowerClumps/);
    assert.match(
        src,
        /async function loadMeadow\(\): Promise<THREE\.Group> \{\s*return buildField\(await meadowAsset\(\), qualityProfile\.tier, SEED\);\s*\}/,
    );
});

test('旧坑使用 V00 原参数：基色/自发光/强度与 CRATER 常量', () => {
    assert.match(src, /const EMISSIVE_RGB: \[number, number, number\] = \[0\.10, 0\.42, 1\.0\];/);
    assert.match(src, /const EMISSIVE_INTENSITY = 0\.45;/);
    assert.match(src, /const CRATER_EMISS_RGB: \[number, number, number\] = QVEC\('cremiss', \[0\.22, 0\.14, 1\.0\]\);/);
    assert.match(src, /const CRATER_EMISS_BASE = 1\.10 \* CRATER_LEVEL;/);
    assert.match(src, /const CRATER_EMISS_INT = QNUM\('crateremiss', 1\)! > 0 \? \(QNUM\('emissk'\) \?\? CRATER_EMISS_BASE\) : 0;/);
    assert.match(src, /const CRATER_TINT_RGB: \[number, number, number\] = QVEC\('crtint', \[1\.34, 0\.85, 1\.45\]\);/);
});

test('坑内材质与会场染色隔离：?crateremiss=0 也回退 V00 原基材', () => {
    // matGlow 从 V00 原基材 mat 克隆，不从会场 matVenue 克隆
    assert.match(src, /matGlow = mat\.clone\(\)/);
    assert.doesNotMatch(src, /matGlow\s*=\s*matVenue/);
    // 坑内：有 matGlow 用 matGlow，关闭发光时回退 a.mat；会场才走 matVenue / matWarm
    assert.match(
        src,
        /const mat = crater\s*\?\s*\(a\.matGlow \?\? a\.mat\)\s*:\s*\(warm \? \(a\.matWarm \?\? a\.matVenue\) : a\.matVenue\);/,
    );
    // 会场保留现有蓝紫与自发光
    assert.match(src, /const VENUE_TINT_RGB: \[number, number, number\] = \[1\.10, 0\.84, 1\.32\];/);
    assert.match(src, /const VENUE_EMISSIVE_RGB: \[number, number, number\] = \[0\.22, 0\.18, 1\.0\];/);
    assert.match(src, /const VENUE_EMISSIVE_INTENSITY = 0\.42;/);
    assert.match(src, /matVenue\.color\.setRGB\(VENUE_TINT_RGB\[0\], VENUE_TINT_RGB\[1\], VENUE_TINT_RGB\[2\]\);/);
});

test('旧坑无暖分支：不构建或使用 matGlowWarm，暖花仅会场', () => {
    assert.doesNotMatch(src, /matGlowWarm/);
    // 会场暖色枝仍在（不删会场混合）
    assert.match(src, /matWarm = mat\.clone\(\);/);
    // build 只在非坑内（会场）判定暖丛
    assert.match(
        src,
        /makeInstances\(a, g\.spots, `\$\{prefix\}-im-\$\{ims\.length\}`, crater, !crater && isWarmCluster\(g\.cx, g\.cz\)\)/,
    );
    // 会场与旧坑装配入口：旧坑固定 crater=true
    assert.match(src, /build\(gltf\.scene, toGroups\(spots, clusters\), 'flower-clusters'\)/);
    assert.match(src, /build\(gltf\.scene, toGroups\(crater\.spots, crater\.clusters\), 'flower-clusters-crater', true\)/);
});
