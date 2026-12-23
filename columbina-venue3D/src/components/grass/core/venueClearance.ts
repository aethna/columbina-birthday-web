import { DataTexture, LinearFilter, RedFormat, type Vector3 } from 'three/webgpu'
import { DESK_XZ, HUB_XZ, MAILBOX_XZ, POINT_SPOTS, pointXZ, SPAWN_XZ } from '../../../core/game/layout'
import { useGameStore2 } from '../../../core/game/questStore'
import { QNUM } from '../../../core/utils/query'
import { getNpcMarks, npcMarkVersion } from '../../../ui/npcMapState'
import { BANQUET_ON, BANQUET_X, BANQUET_Z, TABLE_R } from '../../venue/Banquet'
import { GrassClearance } from './grassClearance'
import { tdiff, tdiffZ } from '../../../core/worldWrap'

const game = QNUM('game', 1) > 0
const collect = QNUM('cp', 1) > 0
const hideTaken = QNUM('hidtaken', 1) > 0

export function venueClearance() {
    const field = new GrassClearance()
    const texture = new DataTexture(field.data, field.size, field.size, RedFormat)
    texture.minFilter = texture.magFilter = LinearFilter
    let state = useGameStore2.getState()
    let version = 0
    const paint = () => {
        if (!game) return
        const { phase, picked, lettersReady, lettersSent } = state
        // Leave a soft trodden trail between actual quest destinations, not a bare stripe
        // along the invisible banquet table before the feast.
        field.stroke(SPAWN_XZ, DESK_XZ, .32, 1.2, .49)
        field.stroke(DESK_XZ, HUB_XZ, .28, 1.1, .57)
        field.stroke(DESK_XZ, DESK_XZ, .82, 1.8, .16)
        if (lettersReady || lettersSent) {
            field.stroke(HUB_XZ, MAILBOX_XZ, .28, 1.1, .57)
            field.stroke(MAILBOX_XZ, MAILBOX_XZ, .53, 1.35, .22)
        }
        if (BANQUET_ON && (phase === 'feast' || phase === 'done')) {
            const centre = [BANQUET_X, BANQUET_Z]
            // 压低宴会周边：内圈盖住椅脚/桌脚（座位圈半径 2.82 m、椅背再往外约 0.5 m），
            // 外圈拉宽成 2.25 m 的软坡，避免一圈高草顶到椅背；只压高度，不动草色分区。
            field.stroke(centre, centre, TABLE_R + .95, TABLE_R + 3.2, .10)
        }
        for (const { x, z } of getNpcMarks()) field.stroke([x,z], [x,z], .38, 1.1, .24)
        if (collect && phase !== 'letter') for (const id of Object.keys(POINT_SPOTS)) {
            pointXZ(id).forEach((p, i) => {
                if (!hideTaken || !picked[`${id}:${i}`]) field.stroke(p, p, .36, 1.12, .17)
            })
        }
    }
    return { texture, update(group: Vector3, map: Vector3) {
        const next = useGameStore2.getState()
        if (state.phase !== next.phase || state.picked !== next.picked || state.lettersReady !== next.lettersReady ||
            state.lettersSent !== next.lettersSent) version++
        state = next
        const x=tdiff(group.x,0), z=tdiffZ(group.z,0)
        if (field.update(x, z, version + npcMarkVersion(), paint)) texture.needsUpdate = true
        map.set(field.x + (group.x-x), field.z + (group.z-z), 1 / field.extent)
        return texture.version
    } }
}
