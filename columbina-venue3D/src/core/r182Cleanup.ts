type NodeStore = {
    has(object: object): boolean;
    delete(object: object): unknown;
};

/** Three r182 清空节点表后，R3F 的延后材质销毁仍会尝试递减 usedTimes。
 * 只保护这个 renderer 的空记录，不动原型、有效引用计数或 GPU 错误上报。
 * 升级后重查 https://github.com/mrdoob/three.js/pull/33160 。 */
export function protectLateDisposal(renderer: { _nodes?: NodeStore | null }, revision: string) {
    const nodes = renderer._nodes;
    if (revision !== '182' || !nodes || typeof nodes.has !== 'function' || typeof nodes.delete !== 'function') return;
    const remove = nodes.delete;
    nodes.delete = function(object) {
        return this.has(object) ? remove.call(this, object) : null;
    };
}
