import { describe, expect, it } from 'vitest';
import { kidcadRecipeSchema } from '@toyforge/shared';
import { Editor, itemsFromRecipe } from '../src/kidcad/editor';
import { boundsOfNodes } from '../src/kidcad/model';
import { kidcadRecipe } from '../src/kidcad/stl';

describe('reopening a KidCAD model', () => {
  it('restores the same shapes from the saved recipe', () => {
    const ed = new Editor();
    ed.addShape('cube', [0, 1, 0], '#e88b73');
    ed.addShape('torus', [4, 0.5, 0], '#e89d6b');
    ed.select(ed.items.map((n) => n.id));
    ed.groupSelected();
    const recipe = kidcadRecipe(ed.items);
    const back = itemsFromRecipe(recipe.nodes);
    expect(kidcadRecipe(back)).toEqual(recipe);
    expect(boundsOfNodes(back).min.distanceTo(boundsOfNodes(ed.items).min)).toBeLessThan(1e-9);
    expect(back[0]!.id).not.toBe(ed.items[0]!.id);
  });

  it('keeps the triangles of a merged shape, so it does not come back empty', () => {
    const ed = new Editor();
    ed.addShape('cube', [0, 1, 0], '#e88b73');
    ed.addShape('cube', [1, 1, 0], '#95b8d1');
    ed.select(ed.items.map((n) => n.id));
    ed.mergeSelected();
    const recipe = kidcadRecipe(ed.items);
    expect(kidcadRecipeSchema.safeParse(recipe).success).toBe(true);
    const back = itemsFromRecipe(recipe.nodes);
    expect(back[0]!.shape).toBe('custom');
    expect(back[0]!.triangles?.length).toBe(ed.items[0]!.triangles?.length);
  });

  it('rejects a merged shape that has triangles on a primitive, and a merged shape with none', () => {
    const base = { position: [0, 1, 0], scale: [1, 1, 1], rotation: [0, 0, 0], color: '#e88b73', hole: false };
    expect(kidcadRecipeSchema.safeParse({ version: 2, kind: 'kidcad', nodes: [{ ...base, shape: 'cube', triangles: [0, 0, 0, 1, 0, 0, 0, 1, 0] }] }).success).toBe(false);
    expect(kidcadRecipeSchema.safeParse({ version: 2, kind: 'kidcad', nodes: [{ ...base, shape: 'custom' }] }).success).toBe(false);
  });
});
