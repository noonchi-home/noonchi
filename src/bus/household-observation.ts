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
});

// Earlier recordings omit the actor and tabletop observations.
export const recordedHouseholdObservation = householdObservation.partial({
  remote_off_tv:true, cup_drinking:true, cup_on_dining_table:true, cup_handling:true, cup_free_table_arrival:true,
});
