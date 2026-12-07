import { z } from "zod";

export const householdObservation = z.strictObject({
  seats: z.enum(["clear","obscured","unknown"]),
  people: z.array(z.strictObject({id:z.string().nullable(), attention:z.enum(["toward_tv","elsewhere","unknown"])})),
  dining_food: z.enum(["yes","no","unknown"]),
  remote_off_tv: z.string().nullable(),
  cup_drinking: z.strictObject({cup:z.string(),by:z.string()}).nullable(),
  cup_on_dining_table: z.string().nullable(),
  cup_handling: z.strictObject({cup:z.string(),by:z.string(),action:z.enum(["carry","place_in_sink"])}).nullable(),
  cup_free_table_arrival: z.string().nullable(),
  cup_missing_on_return: z.string().nullable(),
});

export const picturedCupFields = {
  held_cup_over_basin:z.strictObject({cup:z.string(),sink:z.string(),carry_ms:z.int().nonnegative(),
    identity:z.enum(["same_camera_holder_and_cup","uncertain"]),contact:z.enum(["gripped_at_open_kitchen_basin_rim","unresolved"])}).nullable(),
  cup_pouring: z.strictObject({ cup:z.string(), by:z.string() }).nullable(),
  cup_motion: z.strictObject({
    action:z.enum(["leave","return_and_drink","return_and_pour","return_and_hold"]), cup:z.string(),
    drinking_ms:z.int().nonnegative(), left_ms:z.int().nonnegative().nullable(), before_ms:z.int().nonnegative(),
    motion_ms:z.int().nonnegative(), pour_ms:z.int().nonnegative().nullable(),
    identity:z.enum(["same_person_and_cup","uncertain"]), alternatives:z.enum(["none_visible","competing_or_unknown"]),
    motion:z.enum(["person_moves_away_without_cup","person_approaches_and_reaches_for_cup","person_returns_with_pouring_vessel","unresolved"]),
  }).nullable(),
};
export const recordedHouseholdObservation = householdObservation.extend({
  ...picturedCupFields,
  tv_attention: z.strictObject({ person: z.string(), target: z.string().nullable() }).optional(),
}).partial({
  cup_motion:true, cup_pouring:true, held_cup_over_basin:true,
  remote_off_tv:true, cup_drinking:true, cup_on_dining_table:true, cup_handling:true, cup_free_table_arrival:true, cup_missing_on_return:true,
});
