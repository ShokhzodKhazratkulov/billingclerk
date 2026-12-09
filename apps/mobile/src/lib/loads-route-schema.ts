import { z } from 'zod';

export const routeCoordinateSchema = z.tuple([
  z.number().finite().min(-180).max(180),
  z.number().finite().min(-90).max(90),
]);

export const loadRouteGeometrySchema = z.object({
  status: z.enum(['ready', 'incomplete', 'failed']),
  loadId: z.string(),
  distanceMeters: z.number().nullable().optional().default(null),
  durationSeconds: z.number().nullable().optional().default(null),
  coordinates: z.array(routeCoordinateSchema).default([]),
  reason: z.string().nullable().optional(),
  error: z.string().nullable().optional(),
});

export type LoadRouteGeometry = z.infer<typeof loadRouteGeometrySchema>;
