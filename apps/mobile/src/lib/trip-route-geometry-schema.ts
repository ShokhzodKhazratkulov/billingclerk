import { z } from 'zod';
import type { MobileTripRouteGeometry } from '@billingclerk/shared/mobile/trip-route-contract';
import {
  MAX_MOBILE_TRIP_ROUTE_COORDINATES,
  MAX_MOBILE_TRIP_ROUTE_LINES,
} from '@billingclerk/shared/mobile/trip-route-contract';

const coordinateSchema = z.tuple([
  z.number().finite().min(-180).max(180),
  z.number().finite().min(-90).max(90),
]);

const lineSchema = z
  .object({
    id: z.string().min(1),
    fromPointId: z.string().min(1),
    toPointId: z.string().min(1),
    coordinates: z.array(coordinateSchema).min(2),
  })
  .strict();

const readySchema = z
  .object({
    status: z.literal('ready'),
    tripId: z.string().min(1),
    tripVersion: z.number().int().nonnegative(),
    provider: z.literal('mapbox'),
    generatedAt: z.string().min(1),
    lines: z.array(lineSchema).min(1).max(MAX_MOBILE_TRIP_ROUTE_LINES),
  })
  .strict()
  .superRefine((route, context) => {
    const count = route.lines.reduce(
      (sum, line) => sum + line.coordinates.length,
      0
    );
    if (count > MAX_MOBILE_TRIP_ROUTE_COORDINATES) {
      context.addIssue({
        code: 'too_big',
        maximum: MAX_MOBILE_TRIP_ROUTE_COORDINATES,
        origin: 'array',
        inclusive: true,
        message: 'Trip route geometry exceeds the mobile coordinate limit.',
        path: ['lines'],
      });
    }
  });

const incompleteSchema = z
  .object({
    status: z.literal('incomplete'),
    tripId: z.string().min(1),
    tripVersion: z.number().int().nonnegative(),
    reason: z.enum(['coordinates_missing', 'not_enough_points']),
    missingPointIds: z.array(z.string().min(1)).max(MAX_MOBILE_TRIP_ROUTE_LINES + 1),
  })
  .strict();

export const mobileTripRouteGeometrySchema: z.ZodType<MobileTripRouteGeometry> =
  z.union([readySchema, incompleteSchema]);
