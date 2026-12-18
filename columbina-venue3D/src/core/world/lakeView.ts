import { Box3, Frustum, Matrix4, Vector3, type Camera, type Object3D } from 'three/webgpu';
import { LAKE_ON, nearestRegionCenter, smoothstep01 } from '../worldRegions';
import { WORLD_DEPTH } from '../worldWrap';
import { POND_CX, POND_CZ, POND_R_IN, POND_R_OUT } from './waterState';

/** 以最近外岸为准而非旧的坑心 40m。整个湖区内都能看对岸，离开后有 28m 渐隐。 */
export function lakeFade(radius: number, wide=false): number {
    // Let the water recede with the distant landscape, before the nearest
    // periodic copy changes on the shorter axis. Walking keeps the small active window.
    if (wide && LAKE_ON) return 1 - smoothstep01(WORLD_DEPTH / 2 - 64, WORLD_DEPTH / 2 - 6, radius);
    return 1 - smoothstep01(POND_R_OUT + 36, POND_R_OUT + 64, radius);
}

const eye = new Vector3();
/** 水面和补片都只有一份；在最短轴半周期前退净，再切换副本。 */
export function alignLake(mesh: Object3D, camera: Camera): number {
    camera.getWorldPosition(eye);
    const center = nearestRegionCenter(eye.x, eye.z, POND_CX, POND_CZ, mesh.position);
    return Math.hypot(eye.x - center.x, eye.z - center.z);
}

/** 单张水面一次提交。按扇区预建薄 AABB，视锥仰望、背岸、俯视干岛时整张跳过。
 * 24 等分包含四个轴向极值，两个半径、两条边的四个端点能保守包住每段圆弧。
 * 几何的额外 pad 只含透明像素；内岸余量覆盖旧水环的渐入带。 */
export function createLakeFrustum(minY: number, maxY: number) {
    const boxes: Box3[] = [];
    const sectors = 24;
    for (let i = 0; i < sectors; i++) {
        const box = new Box3();
        for (const k of [i, i + 1]) {
            const a = k * Math.PI * 2 / sectors;
            for (const r of [LAKE_ON ? POND_R_IN : POND_R_IN - 1, POND_R_OUT]) {
                box.expandByPoint(new Vector3(r*Math.cos(a), minY, r*Math.sin(a)));
            }
        }
        box.max.y = maxY;
        boxes.push(box.expandByScalar(0.08));
    }
    // 盒子都在湖区局部空间。给视锥加一次模型平移，不逐帧搬动 24 个包围盒。
    const center = new Vector3();
    const clip = new Matrix4(), model = new Matrix4();
    const frustum = new Frustum();
    return (camera: Camera): boolean => {
        camera.updateWorldMatrix(true, false);
        center.setFromMatrixPosition(camera.matrixWorld);
        nearestRegionCenter(center.x, center.z, POND_CX, POND_CZ, center);
        model.makeTranslation(center.x, 0, center.z);
        clip.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).multiply(model);
        frustum.setFromProjectionMatrix(clip, camera.coordinateSystem, camera.reversedDepth);
        for (const box of boxes) if (frustum.intersectsBox(box)) return true;
        return false;
    };
}
