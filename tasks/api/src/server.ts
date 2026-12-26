import { createApplication } from "./app.ts";

const application = await createApplication();
const port = Number.parseInt(process.env.PORT ?? "3000", 10);
const url = await application.start(port);
console.log(`Commerce API listening on ${url}`);

async function shutdown(): Promise<void> {
  await application.close();
  process.exit(0);
}

process.once("SIGINT", () => {
  void shutdown();
});
process.once("SIGTERM", () => {
  void shutdown();
});
