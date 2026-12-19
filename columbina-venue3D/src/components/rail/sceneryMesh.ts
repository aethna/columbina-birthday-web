import { BufferGeometry, Color, Float32BufferAttribute, Mesh, ShapeUtils, Vector2, Vector3, type Material } from 'three/webgpu';

export { Color, Vector3 };

// Per-vertex finish: metal fraction, roughness, relief, wood zone (0 none, 1 hull, 2 deck, 3 seat).
export type Finish=readonly [number,number,number,number];

/** Static batches. Corners shared within a face only, so bevels and crystal facets stay sharp. */
export class Facets {
    private positions: number[] = [];
    private colors: number[] = [];
    private indices: number[] = [];
    /** Optional explicit unwrap, in the same corner order as tri/quad (before indexing). */
    readonly coords: number[] = [];
    private finishes: number[] = [];
    finish?: (paint:Color)=>Finish;

    private vertex(v: Vector3, c: Color) {
        this.positions.push(v.x,v.y,v.z);
        this.colors.push(c.r,c.g,c.b);
        if(this.finish)this.finishes.push(...this.finish(c));
    }

    tri(a: Vector3, b: Vector3, c: Vector3, ca: Color, cb=ca, cc=ca) {
        const i=this.positions.length/3;
        this.vertex(a,ca); this.vertex(b,cb); this.vertex(c,cc);
        this.indices.push(i,i+1,i+2);
    }

    quad(a: Vector3, b: Vector3, c: Vector3, d: Vector3, ca: Color, cb=ca, cc=ca, cd=ca) {
        const i=this.positions.length/3;
        this.vertex(a,ca); this.vertex(b,cb); this.vertex(c,cc); this.vertex(d,cd);
        this.indices.push(i,i+1,i+2, i,i+2,i+3);
    }

    /** Join two equal, clockwise (viewed from above) XZ rings, lower first. */
    sides(lo: Vector3[], hi: Vector3[], bottom: Color, top=bottom) {
        for(let i=0;i<lo.length;i++) {
            const j=(i+1)%lo.length;
            this.quad(lo[i],hi[i],hi[j],lo[j],bottom,top,top,bottom);
        }
    }

    cap(ring: Vector3[], color: Color, up=true) {
        for(let i=2;i<ring.length;i++) {
            this.tri(ring[0],ring[up?i:i-1],ring[up?i-1:i],color);
        }
    }

    /** Extrude an XY silhouette with concave notches. map() also handles the monument's lean. */
    relief(outline:number[][], map:(x:number,y:number,z:number)=>Vector3, back:number, front:number, face:Color, side:Color) {
        const contour=outline.map(([x,y])=>new Vector2(x,y));
        const lo=outline.map(([x,y])=>map(x,y,back)), hi=outline.map(([x,y])=>map(x,y,front));
        for(const [i,j,k] of ShapeUtils.triangulateShape(contour,[])){
            this.tri(hi[i],hi[j],hi[k],face);
            this.tri(lo[i],lo[k],lo[j],face);
        }
        for(let i=0;i<lo.length;i++){
            const j=(i+1)%lo.length;
            this.quad(lo[i],lo[j],hi[j],hi[i],side);
        }
        return [lo,hi];
    }

    mesh(name: string, material: Material, uvRepeat = 0) {
        const geometry=new BufferGeometry();
        geometry.setAttribute('position',new Float32BufferAttribute(this.positions,3));
        geometry.setAttribute('color',new Float32BufferAttribute(this.colors,3));
        if(this.finish)geometry.setAttribute('finish',new Float32BufferAttribute(this.finishes,4));
        geometry.setIndex(this.indices);
        geometry.computeVertexNormals();
        if(this.coords.length) {
            if(this.coords.length!==geometry.attributes.position.count*2)throw Error(`${name}: UV 与顶点数不符`);
            geometry.setAttribute('uv',new Float32BufferAttribute(this.coords,2));
        } else if(uvRepeat>0) {
            const uv=new Float32Array(geometry.attributes.position.count*2);
            const pos=geometry.attributes.position;
            const a=new Vector3(),b=new Vector3(),c=new Vector3(),d=new Vector3();
            // The two triangles in quad() share the first corner. Choose the axis
            // retaining the most area on the worse half, without folding the UVs.
            for(let i=0;i<this.indices.length;) {
                const quad=this.indices[i]===this.indices[i+3];
                a.fromBufferAttribute(pos,this.indices[i]);
                b.fromBufferAttribute(pos,this.indices[i+1]).sub(a);
                c.fromBufferAttribute(pos,this.indices[i+2]).sub(a);
                b.cross(c).normalize();
                if(quad) {
                    d.fromBufferAttribute(pos,this.indices[i+5]).sub(a);
                    c.cross(d).normalize();
                } else c.copy(b);
                let axis=0,best=-1;
                for(let j=0;j<3;j++) {
                    const x=b.getComponent(j),y=c.getComponent(j);
                    const score=x*y>0?Math.min(Math.abs(x),Math.abs(y)):-1;
                    if(score>best) { best=score; axis=j; }
                }
                const u=axis===0?2:0,v=axis===1?2:1;
                const end=i+(quad?6:3);
                for(let k=i;k<end;k++) {
                    const j=this.indices[k];
                    uv[2*j]=this.positions[3*j+u]*uvRepeat;
                    uv[2*j+1]=this.positions[3*j+v]*uvRepeat;
                }
                i=end;
            }
            geometry.setAttribute('uv',new Float32BufferAttribute(uv,2));
        }
        geometry.computeBoundingSphere();
        const mesh=new Mesh(geometry,material);
        mesh.name=name;
        return mesh;
    }
}
