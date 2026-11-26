import { expect, test } from "bun:test";
import { gatewayEndpoint, sameGateway } from "@/shared/gateway-endpoint";

test("cosmetic differences name the same gateway", () => {
  expect(
    sameGateway("https://api.openai.com/v1", " HTTPS://API.OpenAI.com:443/v1/ ")
  ).toBe(true);
  expect(gatewayEndpoint("http://localhost:4000/v1//")).toBe(
    "http://localhost:4000/v1"
  );
});

test("another host, port or path is another gateway", () => {
  const saved = "https://api.openai.com/v1";
  expect(sameGateway(saved, "https://openrouter.ai/api/v1")).toBe(false);
  expect(sameGateway(saved, "https://api.openai.com.evil.example/v1")).toBe(
    false
  );
  expect(sameGateway(saved, "http://api.openai.com/v1")).toBe(false);
  expect(
    sameGateway(
      "https://gateway.ai.cloudflare.com/v1/mine/gw/compat",
      "https://gateway.ai.cloudflare.com/v1/theirs/gw/compat"
    )
  ).toBe(false);
  expect(
    sameGateway("http://localhost:4000/v1", "http://localhost:4001/v1")
  ).toBe(false);
});
