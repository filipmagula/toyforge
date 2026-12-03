import { z } from 'zod';

/** Primitive shapes a KidCAD model is built from. `custom` = result of a merge/cut (geometry is in the STL only). */
export const KIDCAD_PRIMITIVES = ['cube', 'cuboid', 'sphere', 'cylinder', 'cone', 'pyramid', 'prism', 'dome', 'torus', 'custom'] as const;
export type KidCadPrimitive = (typeof KIDCAD_PRIMITIVES)[number];

export const KIDCAD_VERSION = 2 as const;
export const KIDCAD_MAX_TOP_LEVEL = 200;
export const KIDCAD_MAX_CHILDREN = 50;
/** Triangles kept for one merged (custom) shape. */
export const KIDCAD_MAX_TRIANGLES = 6000;

/** Scene units are 10 mm each in the exported STL (same as the character builder). */
export const KIDCAD_MM_PER_UNIT = 10;

/** A node of the KidCAD scene tree. Groups hold children whose transforms are relative to the group. */
export interface KidCadNode {
  shape: KidCadPrimitive | 'group';
  position: [number, number, number];
  scale: [number, number, number];
  rotation: [number, number, number];
  color: string;
  hole: boolean;
  children?: KidCadNode[];
  /** Only for `custom` shapes: unit-box triangles, 9 numbers each. */
  triangles?: number[];
}

const num = (min: number, max: number) => z.number().finite().min(min).max(max);
const triple = (min: number, max: number) => z.tuple([num(min, max), num(min, max), num(min, max)]);
const hex = z.string().regex(/^#[0-9a-f]{6}$/i);

export const kidcadNodeSchema: z.ZodType<KidCadNode> = z.lazy(() =>
  z.strictObject({
    shape: z.enum([...KIDCAD_PRIMITIVES, 'group']),
    position: triple(-30, 30),
    scale: triple(0.1, 30),
    rotation: triple(-3.2, 3.2),
    color: hex,
    hole: z.boolean(),
    children: z.array(kidcadNodeSchema).max(KIDCAD_MAX_CHILDREN).optional(),
    triangles: z.array(z.number().finite().min(-4).max(4)).max(9 * KIDCAD_MAX_TRIANGLES).refine((a) => a.length % 9 === 0, 'whole triangles only').optional(),
  }).refine((n) => (n.shape === 'group') === (n.children !== undefined), 'only groups have children')
    .refine((n) => (n.shape === 'custom') === (n.triangles !== undefined), 'only custom shapes have triangles'),
) as z.ZodType<KidCadNode>;

/** Descriptive record of the scene the kid built; the uploaded STL is the printable file. */
export const kidcadRecipeSchema = z.strictObject({
  version: z.literal(KIDCAD_VERSION),
  kind: z.literal('kidcad'),
  nodes: z.array(kidcadNodeSchema).min(1).max(KIDCAD_MAX_TOP_LEVEL),
});

export type KidCadRecipe = z.infer<typeof kidcadRecipeSchema>;
