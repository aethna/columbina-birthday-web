import { useFrame } from '@react-three/fiber';
import { qualityProfile } from '../../core/quality';
import { QNUM } from '../../core/utils/query';
import { buildSlope, meadowAsset } from '../flower/meadowField';
import { useLocalAsset } from './stream';

async function loadSlope() {
    if (QNUM('flower', 1) <= 0) return null;
    return buildSlope(await meadowAsset(), qualityProfile.tier);
}

export function Wildflowers() {
    const field=useLocalAsset(loadSlope);
    useFrame(({camera})=>field?.userData.update(camera.position.x,camera.position.z));
    return field ? <primitive object={field}/> : null;
}
