import { createRuntime } from "./runtime.mjs";
import { assets, loginPage } from "booth:assets";

const file = "registrations.json";
let cache;

const fetch = createRuntime({
  assets, loginPage,
  async loadAttendees(env) {
    if (cache?.expires > Date.now()) return cache.people;
    const object = await env.ATTENDEES.get(file);
    if (!object) throw new Error("No attendees imported");
    const people = await object.json();
    cache = { people, expires: Date.now() + 60_000 };
    return people;
  },
  async importAttendees(env, people) {
    await env.ATTENDEES.put(file, JSON.stringify(people), { httpMetadata: { contentType: "application/json" } });
    cache = undefined;
  }
});

export default { fetch };
