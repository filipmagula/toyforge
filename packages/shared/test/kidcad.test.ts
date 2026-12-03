import { describe, expect, it } from 'vitest';
import { BLANK_RECIPE, isKidCadRecipe, kidcadRecipeSchema, modelRecipeSchema, type KidCadNode } from '../src/index';

const cube: KidCadNode = {
  shape: 'cube',
  position: [0, 1, 0],
  scale: [2, 2, 2],
  rotation: [0, 0, 0],
  color: '#e88b73',
  hole: false,
};

const recipe = (nodes: unknown[]) => ({ version: 2, kind: 'kidcad', nodes });

describe('KidCAD recipe', () => {
  it('accepts a flat scene with a hole and a group', () => {
    const hole = { ...cube, shape: 'sphere', hole: true, color: '#94a3b8' };
    const group = { shape: 'group', position: [4, 1, 0], scale: [1, 1, 1], rotation: [0, 0, 0], color: '#a3bfa8', hole: false, children: [cube] };
    expect(kidcadRecipeSchema.safeParse(recipe([cube, hole, group])).success).toBe(true);
  });

  it('only groups may have children, and groups must have them', () => {
    expect(kidcadRecipeSchema.safeParse(recipe([{ ...cube, children: [cube] }])).success).toBe(false);
    expect(kidcadRecipeSchema.safeParse(recipe([{ ...cube, shape: 'group' }])).success).toBe(false);
  });

  it('rejects unknown shapes, unknown keys, bad colours and out-of-range values', () => {
    expect(kidcadRecipeSchema.safeParse(recipe([{ ...cube, shape: 'banana' }])).success).toBe(false);
    expect(kidcadRecipeSchema.safeParse(recipe([{ ...cube, evil: 1 }])).success).toBe(false);
    expect(kidcadRecipeSchema.safeParse(recipe([{ ...cube, color: 'red' }])).success).toBe(false);
    expect(kidcadRecipeSchema.safeParse(recipe([{ ...cube, scale: [0, 2, 2] }])).success).toBe(false);
    expect(kidcadRecipeSchema.safeParse(recipe([{ ...cube, position: [Number.NaN, 0, 0] }])).success).toBe(false);
  });

  it('rejects an empty scene', () => {
    expect(kidcadRecipeSchema.safeParse(recipe([])).success).toBe(false);
  });

  it('is told apart from a character recipe', () => {
    const parsed = modelRecipeSchema.parse(recipe([cube]));
    expect(isKidCadRecipe(parsed)).toBe(true);
    expect(isKidCadRecipe(modelRecipeSchema.parse(BLANK_RECIPE))).toBe(false);
  });

  it('keeps the character recipe valid under the union, and rejects a bare version 2', () => {
    expect(modelRecipeSchema.safeParse(BLANK_RECIPE).success).toBe(true);
    expect(modelRecipeSchema.safeParse({ version: 2 }).success).toBe(false);
  });
});
