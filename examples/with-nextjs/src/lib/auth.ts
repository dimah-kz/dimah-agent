import { betterAuth } from "better-auth";
import { EXAMPLE_AUTH_SECRET } from "./session";
import { sqlite } from "./sqlite";

export const auth = betterAuth({
  secret: EXAMPLE_AUTH_SECRET,
  baseURL:
    process.env.BETTER_AUTH_URL ??
    `http://localhost:${process.env.PORT ?? "3000"}`,
  database: sqlite(),
  emailAndPassword: {
    enabled: true,
  },
});
