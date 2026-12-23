import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { Group, Vector3 } from 'three';
import { registerHooks } from 'node:module';
import { existsSync } from 'node:fs';

const src = new URL('../src/', import.meta.url).href;
registerHooks({ resolve(id, ctx, next) {
    if (ctx.parentURL?.startsWith(src) && id.startsWith('.') && !/\.\w+$/.test(id)) id += '.ts';
    return next(id, ctx);
} });
globalThis.window = { location: { search: '' } };
const { BANQUET_XZ: [x,z], CAKE_STAND_XZ: [cx,cz] } = await import('../src/core/game/layout.ts');
const path = new URL('../src/core/world/banquetCollision.ts', import.meta.url);
const { mountBanquet, pushBanquet } = existsSync(path) ? await import(path.href) : {};
const player = () => new Vector3(x, 0, z);
function build(r=2.4, h=.78) {
    const group = new Group(), table = new Group();
    table.name = 'banquet_table_0';
    table.position.set(x, .05, z);
    group.add(table);
    return { group, table, release: mountBanquet(group, r, h) };
}

test('委托预加载、空资源、隐藏、拆场时，不产生桌子的隐形碰撞', () => {
    assert.ok(mountBanquet && pushBanquet, '缺失宴会桌碰撞生命周期');
    assert.equal(pushBanquet(player(),.3),false);
    mountBanquet(new Group(),2.4,.78);
    assert.equal(pushBanquet(player(),.3),false);
    const {group,table,release}=build();
    group.visible=false;
    assert.equal(pushBanquet(player(),.3),false);
    group.visible=true;
    assert.equal(pushBanquet(player(),.3),true);
    table.visible=false;
    assert.equal(pushBanquet(player(),.3),false);
    table.visible=true;
    release();
    assert.equal(pushBanquet(player(),.3),false);
});

test('圆桌出现后步行不能穿桌，切蛋糕主位和座位圈仍可走，完全高于桌面时不挡', t => {
    assert.ok(mountBanquet && pushBanquet, '宴会桌没有与自由行走接线');
    const {release}=build();t.after(release);
    const p = new Vector3(cx, 0, cz);
    assert.equal(pushBanquet(p,.3),false);
    for (let i=0;i<100;i++) {
        p.z+=.1;
        pushBanquet(p,.3);
        assert.ok(p.z<=z-2.7+1e-6 && p.y===0);
    }
    assert.ok(Math.abs(p.z-z+2.7)<1e-5);
    for (let k=0;k<15;k++) {
        const a=k*2*Math.PI/15;
        assert.equal(pushBanquet(new Vector3(x+2.82*Math.cos(a),0,z+2.82*Math.sin(a)),.3),false);
    }
    assert.equal(pushBanquet(new Vector3(x,.85,z),.3),false);
    assert.equal(pushBanquet(new Vector3(x+768,0,z),.3),false,'只有本地会场生成桌子，不能在不可见副本挡人');
});

test('宴会根节点随相机平移后只在实物处挡桌椅，原点不留隐形碰撞', t => {
    const {group,release}=build();release();
    const chair=new Group();chair.name='banquet_chair_14';
    chair.position.set(0,0,-9.31);chair.userData.chairInner=new Group();group.add(chair);
    t.after(mountBanquet(group,2.4,.78));
    group.position.set(768,0,-544);
    assert.equal(pushBanquet(player(),.3),false);
    assert.ok(pushBanquet(player().add(group.position),.3));
    const p=new Vector3(0,0,-9.5).add(group.position);
    assert.ok(pushBanquet(p,.3));
    assert.ok(p.z < -544-9.87);
    group.visible=false;
    assert.equal(pushBanquet(player().add(group.position),.3),false);
});

test('圆桌半径、位置、角色体型按实物变化；旧实例卸载不解注册新实例', t => {
    assert.ok(mountBanquet && pushBanquet);
    const old=build(), {table,release}=build(1.7,.55);t.after(release);
    old.release();
    table.position.x+=5;
    assert.equal(pushBanquet(player(),.3),false);
    const p=table.position.clone();
    assert.ok(pushBanquet(p,.37));
    assert.ok(Math.abs(p.distanceTo(table.position)-2.07)<1e-5);
    assert.equal(pushBanquet(p,.37),false);
});

test('主位空椅在桌沿外挡人，不推走切蛋糕站位，也不把椅间空隙变成墙', t => {
    const {group,release}=build();release();
    const chair=new Group();chair.name='banquet_chair_14';
    chair.position.set(0,0,-9.31);chair.userData.chairInner=new Group();
    chair.userData.chairInner.scale.setScalar(.96);group.add(chair);
    t.after(mountBanquet(group,2.4,.78));
    const p=new Vector3(cx,0,cz);
    assert.equal(pushBanquet(p,.3),false);
    for(let i=0;i<36;i++) {p.z+=.04;pushBanquet(p,.3);}
    assert.ok(p.z < -9.87 && p.z > -9.90, `穿过了椅背 ${p.z}`);
    assert.equal(pushBanquet(new Vector3(.62,0,-9.68),.3),false);
    assert.equal(pushBanquet(new Vector3(0,1.01,-9.5),.3),false);
    assert.equal(pushBanquet(p,.3),false);
    chair.visible=false;
    assert.equal(pushBanquet(new Vector3(0,0,-9.5),.3),false);
});

test('侧席按实际朝向和坐高缩放，人物被推出后不在椅背和桌沿之间反复弹跳', t => {
    const {group,release}=build();release();
    const chair=new Group();chair.name='banquet_chair_4';
    chair.position.set(2.7,0,z);chair.rotation.y=-Math.PI/2;
    chair.userData.chairInner=new Group();group.add(chair);
    t.after(mountBanquet(group,2.4,.78));
    chair.userData.chairInner.scale.setScalar(1.25);
    const p=new Vector3(2.64,0,z);
    assert.ok(pushBanquet(p,.3));
    assert.ok(p.x>3.35 && p.x<3.36 && Math.abs(p.z-z)<1e-6);
    assert.equal(pushBanquet(p,.3),false);
});
