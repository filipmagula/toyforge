import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { boundsOfNodes, nodeFrame, type SceneNode } from '../src/kidcad/model';
import { resizeAlongAxis, resizeUniform, type ResizeStart } from '../src/kidcad/resize';

const cube = (over: Partial<SceneNode> = {}): SceneNode => ({
  id: 'c', shape: 'cube', position: [0, 1, 0], scale: [2, 2, 2], rotation: [0, 0, 0], color: '#e88b73', hole: false, ...over,
});

function startOf(node: SceneNode): ResizeStart {
  return {
    position: [...node.position],
    scale: [...node.scale],
    frame: nodeFrame(node),
    bottom: boundsOfNodes([node]).min.y,
  };
}

describe('node frame', () => {
  it('matches the scale for an unrotated shape, centred on its position', () => {
    const f = nodeFrame(cube({ position: [3, 1, -2], scale: [2, 1, 4] }));
    expect(f.size.x).toBeCloseTo(2, 6);
    expect(f.size.y).toBeCloseTo(1, 6);
    expect(f.size.z).toBeCloseTo(4, 6);
    expect(f.center.distanceTo(new THREE.Vector3(3, 1, -2))).toBeLessThan(1e-6);
  });

  it('measures a rotated shape along its own axes, not the world box', () => {
    const f = nodeFrame(cube({ rotation: [0, Math.PI / 4, 0] }));
    expect(f.size.x).toBeCloseTo(2, 6);
    expect(f.size.z).toBeCloseTo(2, 6);
    // The world box of the same cube is wider than its scale, which is what the old handles used.
    const world = boundsOfNodes([cube({ rotation: [0, Math.PI / 4, 0] })]).getSize(new THREE.Vector3());
    expect(world.x).toBeGreaterThan(2.5);
  });
});

describe('resizing a rotated shape', () => {
  it('stretches along the shape\'s own face and keeps the opposite face fixed', () => {
    const node = cube({ rotation: [0, Math.PI / 4, 0] });
    const start = startOf(node);
    const localX = new THREE.Vector3(1, 0, 0);
    const worldX = localX.clone().applyQuaternion(start.frame.quat);
    const farBefore = start.frame.center.clone().addScaledVector(worldX, -1);

    // Pointer moves one unit along the handle's world direction.
    resizeAlongAxis(node, start, localX, worldX.clone(), 0.5);

    // One unit of pointer travel ⇒ size 2 → 3 along X; Y and Z untouched.
    expect(node.scale[0]).toBeCloseTo(3, 6);
    expect(node.scale[1]).toBeCloseTo(2, 6);
    expect(node.scale[2]).toBeCloseTo(2, 6);
    const farAfter = nodeFrame(node).center.clone().addScaledVector(worldX, -1.5);
    expect(farAfter.distanceTo(farBefore)).toBeLessThan(1e-6);
  });

  it('a handle on a tilted shape grows the shape the handle is on, not the world axis under it', () => {
    const node = cube({ rotation: [0, Math.PI / 4, 0] });
    const start = startOf(node);
    // Handle on the shape's local +X face, dragged along world +Z. The face points 45° away from Z,
    // so only cos 45° of the drag counts: −0.707 ⇒ size 2 − 0.707 = 1.293 ⇒ snaps to 1.5 (step 0.5).
    const localX = new THREE.Vector3(1, 0, 0);
    const worldZ = new THREE.Vector3(0, 0, 1);
    resizeAlongAxis(node, start, localX, worldZ.clone(), 0.5);
    expect(node.scale[0]).toBeCloseTo(1.5, 6);
    expect(node.scale[1]).toBeCloseTo(2, 6);
    expect(node.scale[2]).toBeCloseTo(2, 6);
  });

  it('a uniform resize keeps a tilted shape resting on the floor', () => {
    // A 2-unit cube tipped 45° about Z: its lowest corner is √2 below the centre.
    const node = cube({ position: [0, Math.SQRT2, 0], rotation: [0, 0, Math.PI / 4] });
    expect(boundsOfNodes([node]).min.y).toBeCloseTo(0, 6);
    resizeUniform(node, startOf(node), 2, 0.5);
    expect(boundsOfNodes([node]).min.y).toBeCloseTo(0, 6);
    expect(node.scale).toEqual([4, 4, 4]);
  });

  it('never lets a stretched shape sink below the floor', () => {
    const node = cube({ position: [0, 1, 0], rotation: [0, 0, Math.PI / 4] });
    const start = startOf(node);
    // Pull the lower-right handle downward through the floor.
    const localDir = new THREE.Vector3(0, -1, 0);
    resizeAlongAxis(node, start, localDir, new THREE.Vector3(0, -3, 0), 0.5);
    expect(boundsOfNodes([node]).min.y).toBeGreaterThanOrEqual(-1e-6);
  });
});
