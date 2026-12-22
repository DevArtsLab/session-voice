import { describe, expect, it } from "vitest";
import { createApiClient, schemas } from "./api.gen";

describe("generated API schemas", () => {
  it("loads and parses with the installed zod version", () => {
    const session = {
      id: "s1",
      title: "title",
      text: "text",
      createdAt: "now",
    };
    expect(schemas.SessionOut.parse(session)).toMatchObject(session);
    expect(createApiClient("http://localhost:8000")).toBeDefined();
  });
});
