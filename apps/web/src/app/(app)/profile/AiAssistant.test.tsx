// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({ test: [] as FormData[], save: [] as FormData[] }));

vi.mock("./actions", () => ({
  testAiKeyAction: vi.fn(async (_prev: unknown, fd: FormData) => {
    calls.test.push(fd);
    return { ok: true, model: "gpt-test-mini", models: ["gpt-test-mini", "gpt-test-large"], provider: String(fd.get("provider")) };
  }),
  saveAiKeyAction: vi.fn(async (_prev: unknown, fd: FormData) => {
    calls.save.push(fd);
    return { saved: true };
  }),
  deleteAiKeyAction: vi.fn(),
  setAiModelAction: vi.fn(async () => ({})),
}));
vi.mock("@/components/ai/QuickKeySetup", () => ({ QuickKeySetup: () => null }));

import { AiAssistant, type PresetView } from "./AiAssistant";

afterEach(() => {
  cleanup();
  calls.test.length = 0;
  calls.save.length = 0;
});

const preset = (id: string, label: string, defaultModel: string): PresetView => ({ id, label, keyUrl: null, keyHint: "", defaultModel, needsBaseUrl: false, disabled: false });
const PRESETS = [preset("gemini", "Google Gemini", "gemini-flash-latest"), preset("openai", "OpenAI", "gpt-test-mini")];
const USAGE = { requests: 0, last24h: 0, promptTokens: 0, completionTokens: 0 };

describe("AiAssistant — More options", () => {
  it("saves under the provider that was tested, with that provider's model (S34: a form reset sent an OpenAI key as Gemini)", async () => {
    render(<AiAssistant presets={PRESETS} saved={[]} usage={USAGE} courseDefault={{ provider: null, model: null }} />);
    const providerSelect = screen.getByLabelText("1. Provider") as HTMLSelectElement;
    fireEvent.change(providerSelect, { target: { value: "openai" } });
    fireEvent.change(screen.getByLabelText("3. Paste the key"), { target: { value: "sk-test-0123456789" } });

    fireEvent.click(screen.getByTestId("ai-test-key"));
    await screen.findByTestId("ai-test-ok");
    expect(calls.test[0].get("provider")).toBe("openai");
    // after the test the form still shows (and will send) the provider the person picked
    expect(providerSelect.value).toBe("openai");

    fireEvent.click(screen.getByTestId("ai-save-key"));
    await waitFor(() => expect(calls.save).toHaveLength(1));
    expect(calls.save[0].get("provider")).toBe("openai");
    expect(calls.save[0].get("model")).toBe("gpt-test-mini");
    expect(calls.save[0].get("apiKey")).toBe("sk-test-0123456789");
  });

  it("a submit that can't name its button only tests, never saves", async () => {
    render(<AiAssistant presets={PRESETS} saved={[]} usage={USAGE} courseDefault={{ provider: null, model: null }} />);
    fireEvent.change(screen.getByLabelText("3. Paste the key"), { target: { value: "AIzaSyFAKE0000000000000000000000000000" } });
    fireEvent.submit(screen.getByTestId("ai-add-key"));
    await screen.findByTestId("ai-test-ok");
    expect(calls.test).toHaveLength(1);
    expect(calls.save).toHaveLength(0);
  });
});
