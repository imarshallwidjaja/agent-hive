import { z } from 'zod';

export { z };

/** The raw argument shape an operation declares. */
export type ArgShape = z.ZodRawShape;

/** The parsed input an operation receives for its declared argument shape. */
export type ArgInput<Shape extends ArgShape> = z.infer<z.ZodObject<Shape>>;
