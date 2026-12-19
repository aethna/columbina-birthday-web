import { create } from 'zustand';
import { createVoyage } from './moonVoyage';

// Only UI edges enter React. Camera, locomotion and post-processing read the same frame directly.
export const moon = createVoyage();
export const MOON_LAYER = 7;
export const moonCurtain = { current: null as HTMLDivElement | null };
export const useMoonPanel = create(() => ({
    near: false, phase: moon.phase, wait: 0, board: () => {},
}));
