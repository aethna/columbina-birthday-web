import { useEffect } from 'react';
import { useDeviceDetection } from '@core';
import { useGameStore } from '../store/gameStore';
import { installAutoLandscape } from './mobileView';

export function DeviceDetector() {
  const setIsMobile = useGameStore((state) => state.setIsMobile);
  const isMobile = useDeviceDetection();

  useEffect(() => {
    setIsMobile(isMobile);
    /* 任务11：紧凑 HUD 的 CSS 开关（ui/mobile.css） */
    const root = document.documentElement;
    root.classList.toggle('ui-compact', isMobile);
    return () => { root.classList.remove('ui-compact'); };
  }, [isMobile, setIsMobile]);

  /* 任务11：全屏/回到前台/方向变化时重试横屏锁（Android Chrome 退出全屏会重置锁定） */
  useEffect(() => installAutoLandscape(), []);

  return null;
}
