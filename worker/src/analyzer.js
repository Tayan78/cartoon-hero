// Kör analyskön (worker/src/analysis.js) i ett eget Durable Object, skilt från bevakningen.
// Den som väcker får svar direkt; arbetet görs i timern. Kön och räknarna ligger i databasen.
import { DurableObject } from "cloudflare:workers";
import { runQueue } from "./analysis.js";

export class Analyzer extends DurableObject {
  async kick() {
    if (!(await this.ctx.storage.getAlarm())) await this.ctx.storage.setAlarm(Date.now());
  }
  async alarm() {
    try {
      if ((await runQueue(this.env)).more) await this.ctx.storage.setAlarm(Date.now());
    } catch (err) {
      // Inget eget nytt försök: schemat väcker kön igen inom en minut.
      console.error("analyskön", String(err?.message ?? err));
    }
  }
}
