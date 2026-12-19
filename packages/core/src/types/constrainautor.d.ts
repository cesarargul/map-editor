/** Tipos mínimos de `@kninnug/constrainautor` (los suyos son .ts y no compilan en modo estricto). */
declare module '@kninnug/constrainautor' {
  interface DelaunatorLike {
    coords: ArrayLike<number>;
    triangles: Uint32Array;
    halfedges: Int32Array;
    hull: Uint32Array;
  }
  export default class Constrainautor {
    constructor(del: DelaunatorLike, edges?: readonly [number, number][]);
    del: DelaunatorLike;
    /** Fuerza la arista entre los puntos `p1` y `p2`; lanza si cruza otra restricción o un punto. */
    constrainOne(p1: number, p2: number): number;
    constrainAll(edges: readonly [number, number][]): this;
    isConstrained(edge: number): boolean;
  }
}
