import * as THREE from 'three';
import { boundsOfNodes, type NodeFrame, type SceneNode, type Vec3 } from './model';

export const MIN_SCALE = 0.2;
export const MAX_SCALE = 12;

/** What a node looked like when the resize drag started. */
export interface ResizeStart {
  position: Vec3;
  scale: Vec3;
  frame: NodeFrame;
  /** Lowest world y at drag start, so a uniform resize can keep the bottom where it was. */
  bottom: number;
}

/** Keeps the node above the floor (nothing is allowed under the plate). */
function liftToFloor(node: SceneNode): void {
  const low = boundsOfNodes([node]).min.y;
  if (low < 0) node.position[1] -= low;
}

/**
 * Stretches a node along one of its own axes. `localDir` is the handle's direction in the node's
 * frame (one of ±X/±Y/±Z); `worldDelta` is how far the pointer moved in the world. The face opposite
 * the handle stays put: the node moves by half the change along its own axis.
 */
export function resizeAlongAxis(node: SceneNode, start: ResizeStart, localDir: THREE.Vector3, worldDelta: THREE.Vector3, step: number): void {
  const axis = Math.abs(localDir.x) > 0.5 ? 0 : Math.abs(localDir.y) > 0.5 ? 1 : 2;
  const worldDir = localDir.clone().applyQuaternion(start.frame.quat);
  const startSize = start.frame.size.getComponent(axis);
  // The face moves by the size change plus the half-shift of the centre (diff/2 + diff/2 = diff),
  // so a size change equal to the pointer's travel keeps the handle under the pointer.
  const projected = worldDelta.dot(worldDir);
  const next = THREE.MathUtils.clamp(Math.round((startSize + projected) / step) * step, MIN_SCALE, MAX_SCALE);
  const diff = next - startSize;
  // Shapes are sized by their scale; groups keep their children's proportions.
  node.scale[axis] = start.scale[axis] * (next / Math.max(startSize, 1e-9));
  const shift = worldDir.multiplyScalar(diff / 2);
  node.position = [start.position[0] + shift.x, start.position[1] + shift.y, start.position[2] + shift.z];
  liftToFloor(node);
}

/** Scales a node evenly on all three axes, keeping its lowest point where it was. */
export function resizeUniform(node: SceneNode, start: ResizeStart, factor: number, step: number): void {
  node.scale = [0, 1, 2].map((i) => Math.max(MIN_SCALE, Math.round((start.scale[i]! * factor) / step) * step)) as Vec3;
  node.position[1] += start.bottom - boundsOfNodes([node]).min.y;
  liftToFloor(node);
}
