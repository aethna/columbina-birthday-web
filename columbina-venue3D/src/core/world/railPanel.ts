import { create } from 'zustand';
import type { View } from '../../components/rail/coachView';

export type RailAction='call'|'board'|'drive'|'sit'|'rise'|'outside'|'window'|'leave';
// R3F 与 DOM 是两棵树；只在过渡期间读实际遮罩，站标不触发 React 每帧重绘。
export const railCurtain={current:null as HTMLDivElement|null};
export const stationMarker={current:null as HTMLDivElement|null};
export const useRailPanel=create(()=>({
    board:false,summon:false,fading:false,failed:false,loading:false,riding:false,menu:false,
    phase:'open',speed:0,at:'',next:'',platform:'',braking:false,seat:0,seatNear:0,section:'',view:'cabin' as View,
    action:(_key:RailAction)=>{},
}));
