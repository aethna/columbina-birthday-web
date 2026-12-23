import { useGameStore, CameraMode, selectFreezeLook } from '../../core/store/gameStore';
import { CameraControls } from '@react-three/drei';
import { useFPVCamera } from './hooks/useFPVCamera';
import { useFollowCamera } from './hooks/useFollowCamera';
import { openingView } from './openingView';
import { QNUM, QSTR } from '../../core/utils/query';
import { useCallback, useEffect, useRef } from 'react';
import { useThree } from '@react-three/fiber';
import * as THREE from 'three/webgpu';

type Props = {
  boneName?: string;
};

export const CAMERA_POSITION = new THREE.Vector3(-4, 2, -0.5);
export const CAMERA_LOOKAT = new THREE.Vector3(0, 1, 0);
const INTRO_CAM = QNUM('introcam', 1) !== 0 && !QSTR('char') && !QNUM('colsit', 0);

export function CameraViewControl({ boneName = '頭' }: Props) {
  const cameraMode = useGameStore((state) => state.cameraMode);
  const characterRef = useGameStore((state) => state.characterRef);
  const isGameLoaded = useGameStore((state) => state.isGameStarted);
  const isControlEnabled = useGameStore((state) => state.isControlEnabled);
  const setControlEnabled = useGameStore((state) => state.setControlEnabled);
  // ★ 视角冻结 = 「按住 ALT」（用户 m05698，临时想点界面）**或**「互动界面占着鼠标」
  //   （用户 m00002）。两者做的是同一件事，所以合成一个值，三个入口一起吃：
  //   FPV 鼠标扭头 / Follow 拖拽旋转 / Detached 的 CameraControls 拖拽。
  //   合成规则与理由见 `core/store/gameStore.ts` 的 `selectFreezeLook`。
  const freezeLook = useGameStore(selectFreezeLook);

  const controlsRef = useRef<CameraControls>(null);
  const openingLead = useRef({ x: 0, z: 0, y: 0 });
  const camera = useThree((s) => s.camera);

  useFPVCamera({
    characterRef,
    boneName,
    enabled: cameraMode === CameraMode.FPV && isControlEnabled,
    freezeLook,
  });

  useFollowCamera({
    characterRef,
    controlsRef,
    openingLead,
    enabled: cameraMode === CameraMode.Follow && isControlEnabled,
    freezeLook,
  });

  const resetCamera = useCallback((earlyStop: boolean = true) => {
    if (!characterRef?.current || !controlsRef.current) return Promise.resolve();

    const charPos = characterRef.current.position;
    const pos = charPos.clone().add(CAMERA_POSITION);
    const lookAt = charPos.clone().add(CAMERA_LOOKAT);
    // 只在进场取景一次，之后由原有 CameraControls 处理移动、转向和缩放。
    if (earlyStop && INTRO_CAM && cameraMode === CameraMode.Follow) {
      const view = openingView((camera as THREE.PerspectiveCamera).aspect);
      pos.set(charPos.x + view.x, charPos.y + view.y, charPos.z + view.z);
      openingLead.current.x = view.leadX;
      openingLead.current.z = view.leadZ;
      openingLead.current.y = view.lookY;
      lookAt.x += view.leadX;
      lookAt.y += view.lookY;
      lookAt.z += view.leadZ;
    } else {
      openingLead.current.x = openingLead.current.z = openingLead.current.y = 0;
    }

    const originalThreshold = controlsRef.current.restThreshold;
    controlsRef.current.restThreshold = earlyStop ? 0.05 : originalThreshold;

    return controlsRef.current.setLookAt(
      pos.x, pos.y, pos.z,
      lookAt.x, lookAt.y, lookAt.z,
      true
    ).then(() => {
      if (controlsRef.current) {
        controlsRef.current.restThreshold = originalThreshold;
      }
    });
  }, [characterRef, camera, cameraMode]);

  // initial sequence, reset camera to back
  useEffect(() => {
    if (isGameLoaded && !isControlEnabled) {
      document.body.style.cursor = 'wait';

      let isMounted = true;

      resetCamera(true).then(() => {
        if (isMounted) {
          setControlEnabled(true);
          document.body.style.cursor = 'default';
        }
      });

      return () => {
        isMounted = false;
        document.body.style.cursor = 'default';
      };
    }
  }, [isGameLoaded, isControlEnabled, resetCamera, setControlEnabled]);

  const previousMode = useRef(cameraMode);
  useEffect(() => {
    if (isControlEnabled && previousMode.current !== cameraMode && cameraMode !== CameraMode.FPV) {
      resetCamera(false);
    }
    previousMode.current = cameraMode;
  }, [cameraMode, isControlEnabled, resetCamera]);

  /**
   * 无头验收探针：读**相机自身**的位置/朝向与指针锁状态。
   *
   * 为什么不能靠 `read_image` 看截图判断「视角有没有被冻结」：
   * ALT 冻的是**输入**，画面在两种情况下几乎一模一样 —— 尤其静止时，
   * 相机本来就不动。唯一能分辨的是「合成一堆 mousemove 之后相机有没有转」，
   * 那就必须把相机的数值读出来，而且要在 motion 之前/之后各读一次做差。
   *
   * 读的是真实相机（`useThree().camera`），不是 `controlsRef` 的自报值 ——
   * 自报值在 `enabled=false` 时依然会变，证明不了什么。
   */
  const gl = useThree((s) => s.gl);

  useEffect(() => {
    const w = window as unknown as { __cam?: unknown };
    w.__cam = {
      /** 相机世界坐标 + 欧拉角（度），以及指针是否被锁。 */
      pose: () => {
        const p = camera.position;
        const e = new THREE.Euler().setFromQuaternion(camera.quaternion, 'YXZ');
        const st = useGameStore.getState();
        return {
          x: +p.x.toFixed(4), y: +p.y.toFixed(4), z: +p.z.toFixed(4),
          pitch: +THREE.MathUtils.radToDeg(e.x).toFixed(3),
          yaw: +THREE.MathUtils.radToDeg(e.y).toFixed(3),
          locked: document.pointerLockElement !== null,
          mode: cameraMode,
          ctrl: isControlEnabled,
          // ★ 合成值（ALT ∨ 互动占用），不是裸的 `isCursorFree` —— 验收脚本要能
          //   一眼看出「冻结到底生效了没有」，不该再自己 OR 一遍。
          freeze: selectFreezeLook(st),
          // ⚠️ FPV 的**鼠标**扭头在设备被判成移动端时整条不挂（走触摸那一路）。
          //    无头浏览器里 `matchMedia('(pointer: coarse)')` 可能为真，那样
          //    「FPV 不转」是**探针不可达**而不是代码 bug —— 必须把这个值带出来分辨。
          mobile: st.isMobile,
        };
      },
      /**
       * 合成一次鼠标移动。一次性派发在 `document.body` 上、`bubbles:true` ——
       * 事件会依次冒泡到 document（`useFollowCamera` 的旋转监听）再冒到 window
       * （`useFPVCamera` 的扭头监听），一趟把两条路都喂到，且只喂一次。
       *
       * ⚠️ `movementX/Y` 在 MouseEvent 上只读，构造参数里给了也无效，
       *    只能用 `defineProperty` 覆盖实例属性。
       * ⚠️ FPV 那条路读的是**绝对坐标** `clientX/Y`（不是 movement），所以调用方
       *    必须让它逐次变化，喂同一个坐标等于只写了一次目标角。
       */
      nudge: (dx: number, dy: number, cx = 900, cy = 200) => {
        const ev = new MouseEvent('mousemove', {
          bubbles: true, cancelable: true, clientX: cx, clientY: cy,
        });
        Object.defineProperty(ev, 'movementX', { value: dx });
        Object.defineProperty(ev, 'movementY', { value: dy });
        document.body.dispatchEvent(ev);
        return true;
      },
      /**
       * 合成一次真正的**指针拖拽**。
       *
       * 为什么 `nudge` 不够：Detached 模式的拖拽由 `camera-controls` 自己处理，
       * 它挂的是 `pointerdown`(canvas) / `pointermove`(document) / `pointerup`(document)
       * —— 而且是**独立于 `mousemove` 的另一套事件**。`nudge` 只发 mousemove，
       * 那边一个字节都收不到，于是「拖不动」会被误读成「冻结生效了」。
       *
       * 顺序也不能省：`onPointerDown` 会往 `_activePointers` 里推一个指针，
       * `onPointerMove` 要按 `pointerId` 去里面找；没有 down 就直接 move，
       * `_findPointerById` 返回 undefined，事件被静默丢弃。
       */
      drag: (dx: number, dy: number, steps = 8) => {
        const canvas = gl.domElement;
        const base = { bubbles: true, cancelable: true, pointerId: 7, pointerType: 'mouse', isPrimary: true, button: 0 };
        const mk = (type: string, buttons: number, cx: number, cy: number) => {
          const ev = new PointerEvent(type, { ...base, buttons, clientX: cx, clientY: cy });
          return ev;
        };
        canvas.dispatchEvent(mk('pointerdown', 1, 500, 300));
        for (let i = 1; i <= steps; i++) {
          const ev = mk('pointermove', 1, 500 + i * 12, 300);
          Object.defineProperty(ev, 'movementX', { value: dx / steps });
          Object.defineProperty(ev, 'movementY', { value: dy / steps });
          document.dispatchEvent(ev);
        }
        document.dispatchEvent(mk('pointerup', 0, 500 + steps * 12, 300));
        return true;
      },
      /**
       * t7（dev-sleeve）验收机位：把相机摆到角色「正前方」或「正侧方」。
       *
       * 为什么不直接改 `camera.position`：相机每帧由 `camera-controls` 写回，
       * 手工改会被下一帧覆盖；`setLookAt` 改的是控制器的**目标位姿**，才留得住。
       * `false` = 不插值、当帧到位（截图脚本等 1 秒就够）。
       *
       * `which='front'` ⇒ 站在她前进方向的前方往回看（能看清左右两袖是否各自向外）；
       * `which='side'`  ⇒ 站在她右手边横着看（能看清袖片与衣身的间隙）。
       * `r` 缺省 2.6 m：刚好把整条下垂的袖子收进 560×560 画面。
       */
      view: (which: 'front' | 'side' = 'front', tx = 0, ty = 1.05, tz = -10, r = 2.6) => {
        const c = controlsRef.current;
        if (!c) return false;
        const px = which === 'side' ? tx + r : tx;
        const pz = which === 'side' ? tz : tz - r;
        c.setLookAt(px, ty + 0.15, pz, tx, ty, tz, false);
        return true;
      },
      /** t7 补拍：袖片特写。相机放在她自己坐标系里的 (dx, dy, dz) 偏移处，看向 (0, lookY, 0)+她。缺省对侧机位（她左手边），能同时看到她胸前与袖外侧两条轮廓线。 */
      closeup: (dx = -0.85, dy = 0.35, dz = -0.95, lookY = 0.95, tx0 = 0, tz0 = -10) => {
        const c = controlsRef.current;
        if (!c) return false;
        c.setLookAt(tx0 + dx, lookY + dy, tz0 + dz, tx0, lookY, tz0, false);
        return true;
      },
      /**
       * 探针专用：把相机放到「任意方位」并保持。
       *
       * 为什么必须有这个：`camera.position.set(...)` 手工改会被 `camera-controls`
       * 每帧写回（实测 `__dsh.camera.position` 恒为场景缺省 `[20,20,30]`，距角色 48.85 m），
       * 于是「钉机位截图」拍到的一直是缺省全景，却看起来像出图正常 —— 这是个静默失败。
       * 必须走 `setLookAt` 改**控制器的目标位姿**才留得住，和 `view`/`closeup` 同一个理由。
       *
       * `azimuth`：以角色为原点、绕世界 +Y 的角度（度）。
       * 实测标定（`_logs/round39/r39cb.jsonl` + 背面图核对）：`gry=0` 时角色**面向 +Z**
       * （azimuth=0 且相机在 +Z 侧拍到的是脸），所以**背后 = −Z 方向** ⇒
       * `azimuth=0` 相机放在 `tz − dist`（正后方），`azimuth=180` 是正面。
       * （旧标定 `u39gry.js` 说「背后 = +Z」是把双马尾垂在肩前误读成了背面方向，作废。）
       */
      back: (opts: { azimuth?: number | null; dist?: number; hy?: number; ly?: number; side?: number } = {}) => {
        const c = controlsRef.current;
        if (!c) return false;
        // 角色实际位置从 `__mmd.pos()` 读（store 里没有 playerPos 字段，别猜）。
        // 实测走动也是原地步态：`pos()` 恒为 [0, ~0.34, -10]，只有 y 随起伏微动。
        let tx = 0, ty = 0.34, tz = -10;
        const mmd = (window as unknown as { __mmd?: { pos?: () => number[] } }).__mmd;
        const pp = mmd?.pos?.();
        if (pp && pp.length === 3) { tx = pp[0]; ty = pp[1]; tz = pp[2]; }
        const dist = opts.dist ?? 2.2;
        const hy = opts.hy ?? 1.55;
        const ly = opts.ly ?? 1.55;
        const side = opts.side ?? 0;
        const az = opts.azimuth;
        const a = ((az == null ? 0 : az) * Math.PI) / 180;
        // 背后方向 = (−sin, −cos)；右手方向 = (cos, −sin)
        const px = tx - Math.sin(a) * dist + Math.cos(a) * side;
        const pz = tz - Math.cos(a) * dist - Math.sin(a) * side;
        c.setLookAt(px, ty + hy, pz, tx, ty + ly, tz, false);
        return { px, py: ty + hy, pz, tx, ty, tz };
      },
    };
    return () => { delete w.__cam; };
  }, [camera, gl, cameraMode, isControlEnabled]);

  return (
    <CameraControls
      ref={controlsRef}
      makeDefault
      enabled={cameraMode !== CameraMode.FPV && isControlEnabled && !freezeLook}
      minDistance={2}
      maxDistance={20}
      maxPolarAngle={Math.PI / 2}
      smoothTime={isControlEnabled ? 0.1 : 1}
    />
  );
}
