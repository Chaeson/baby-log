import { notificationScheduler } from "./push.mjs";

export async function handler() {
  return notificationScheduler();
}
