// Ersätter "cloudflare:workers" i Node-tester (bara det bevakningen använder).
export class DurableObject {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
  }
}
