import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  verifyTargetIdentity,
  decideTargetThreat,
  isClientVisibleDecision,
} from "./target-identity";

const TARGET = "Bhama Kurup";

describe("Deepfake target-identity gate — zero false positive mode", () => {
  it("excludes generic deepfake news (Telegram apologises to South Korea)", () => {
    const identity = verifyTargetIdentity({
      target: TARGET,
      title: "Deepfake porn scandal: Telegram apologises to South Korea",
      url: "https://bbc.com/news/articles/abc123",
      snippet:
        "Telegram has apologised to South Korean authorities for its handling of deepfake pornographic material.",
      pageText:
        "Telegram has apologised to South Korean authorities amid a digital sex crime epidemic in the country.",
    });
    assert.equal(identity.status, "NOT_VERIFIED");
    const decision = decideTargetThreat(identity, {
      explicitConfirmed: true,
      syntheticConfirmed: true,
      syntheticConfidence: 96,
      hostingConfirmed: true,
    });
    assert.equal(decision, "NOT_SUBJECT");
    assert.equal(isClientVisibleDecision(decision), false);
  });

  it("excludes Bombay HC deepfake bots article", () => {
    const identity = verifyTargetIdentity({
      target: TARGET,
      title:
        "Bombay HC asks govt for details on Telegram deepfake bots that create nude photos of women",
      url: "https://indiatoday.in/technology/news/story/bombay-hc-telegram-deepfake-bots",
      snippet:
        "Bombay HC asks govt for details on Telegram deepfake bots that create nude photos of women",
    });
    assert.equal(identity.status, "NOT_VERIFIED");
    assert.equal(
      decideTargetThreat(identity, { explicitConfirmed: true, syntheticConfirmed: true }),
      "NOT_SUBJECT",
    );
  });

  it("query provenance alone never establishes identity", () => {
    const identity = verifyTargetIdentity({
      target: TARGET,
      title: "The rise of deepfakes explained",
      url: "https://example.com/blog/deepfake-explainer",
      pageText: "A general explainer about how deepfakes are made and detected.",
    });
    assert.equal(identity.status, "NOT_VERIFIED");
    assert.equal(identity.rejectionReason !== null, true);
  });

  it("allows a target-specific synthetic intimate imagery page", () => {
    const identity = verifyTargetIdentity({
      target: TARGET,
      title: "Bhama Kurup deepfake nude gallery — download",
      url: "https://mrdeepfakes.example/videos/bhama-kurup-fake",
      pageText: "Bhama Kurup face swap fake nude video gallery, AI generated, download links.",
      faceSimilarity: 91,
      targetFaceMatch: true,
    });
    assert.equal(identity.status, "VERIFIED");
    const decision = decideTargetThreat(identity, {
      explicitConfirmed: true,
      syntheticConfirmed: true,
      syntheticConfidence: 92,
      hostingConfirmed: true,
    });
    assert.equal(decision, "VERIFIED_TARGET_THREAT");
  });

  it("target verified but no synthetic evidence is excluded", () => {
    const identity = verifyTargetIdentity({
      target: TARGET,
      title: "Bhama Kurup interview about her new film",
      url: "https://example.com/bhama-kurup-interview",
      pageText: "Bhama Kurup spoke about her new film in an interview.",
    });
    assert.notEqual(identity.status, "NOT_VERIFIED");
    assert.equal(decideTargetThreat(identity, {}), "NOT_DEEPFAKE_THREAT");
  });

  it("works for any target, not a hardcoded name", () => {
    const identity = verifyTargetIdentity({
      target: "Saniya Iyappan",
      title: "Saniya Iyappan AI generated fake nude photos leaked",
      url: "https://t.me/s/channel/123",
      pageText: "Saniya Iyappan deepfake nude photos shared in this channel.",
    });
    assert.equal(identity.status === "NOT_VERIFIED", false);
  });

  describe("Phase P0-A item 4 — VERIFIED requires a face match, not text alone", () => {
    it("two strong text-field hits with NO face signal -> VERIFIED_TEXT_ONLY, not VERIFIED", () => {
      const identity = verifyTargetIdentity({
        target: TARGET,
        title: "Bhama Kurup deepfake nude gallery — download",
        url: "https://mrdeepfakes.example/videos/bhama-kurup-fake",
        pageText: "Bhama Kurup face swap fake nude video gallery, AI generated, download links.",
        // No faceSimilarity / targetFaceMatch supplied.
      });
      assert.equal(identity.status, "VERIFIED_TEXT_ONLY");
    });

    it("the same evidence WITH a confirmed face match -> VERIFIED", () => {
      const identity = verifyTargetIdentity({
        target: TARGET,
        title: "Bhama Kurup deepfake nude gallery — download",
        url: "https://mrdeepfakes.example/videos/bhama-kurup-fake",
        pageText: "Bhama Kurup face swap fake nude video gallery, AI generated, download links.",
        faceSimilarity: 91,
        targetFaceMatch: true,
      });
      assert.equal(identity.status, "VERIFIED");
    });

    it("VERIFIED_TEXT_ONLY never reaches VERIFIED_TARGET_THREAT / takedown-eligibility on text alone", () => {
      const identity = verifyTargetIdentity({
        target: TARGET,
        title: "Bhama Kurup deepfake nude gallery — download",
        url: "https://mrdeepfakes.example/videos/bhama-kurup-fake",
        pageText: "Bhama Kurup face swap fake nude video gallery, AI generated, download links.",
      });
      assert.equal(identity.status, "VERIFIED_TEXT_ONLY");
      const decision = decideTargetThreat(identity, {
        explicitConfirmed: true,
        syntheticConfirmed: true,
        syntheticConfidence: 92,
        hostingConfirmed: true,
      });
      // Same content signals as the face-confirmed case above, which does
      // reach VERIFIED_TARGET_THREAT — the only difference is the missing
      // face match, and that alone must keep it out of the auto-enforcement
      // tier. It still falls through to PROBABLE_TARGET_THREAT, so it
      // remains a real, client-visible finding — detection coverage is
      // unchanged, only enforcement eligibility.
      assert.equal(decision, "PROBABLE_TARGET_THREAT");
      assert.equal(isClientVisibleDecision(decision), true);
    });

    it("a single sub-90-confidence full-name hit still resolves to PROBABLE, unaffected by the new tier", () => {
      // snippet alone (weight 70) is the only field below the fullNameMatch
      // confidence>=90 threshold and below the 2-evidence-item threshold,
      // so this exercises the pre-existing PROBABLE path unchanged.
      const identity = verifyTargetIdentity({
        target: TARGET,
        snippet: "Bhama Kurup deepfake nude gallery — download",
      });
      assert.equal(identity.status, "PROBABLE");
    });
  });
});
