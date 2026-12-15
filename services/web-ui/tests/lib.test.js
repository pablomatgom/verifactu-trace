import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  canRetry,
  describeSubmission,
  describeVerification,
  errorMessage,
  formatAmount,
  isUuid,
  sameNumber,
} from "../public/lib.js";

describe("isUuid", () => {
  it("accepts an identifier, in any case and with spaces around", () => {
    assert.equal(isUuid("5d2e8a6c-1f40-4b9a-9c77-3e0a6b4d1f52"), true);
    assert.equal(isUuid("  5D2E8A6C-1F40-4B9A-9C77-3E0A6B4D1F52 "), true);
  });

  it("rejects an invoice number and other text", () => {
    assert.equal(isUuid("F-2026-000001"), false);
    assert.equal(isUuid("5d2e8a6c-1f40-4b9a-9c77"), false);
    assert.equal(isUuid(""), false);
  });
});

describe("sameNumber", () => {
  it("ignores capitals and surrounding spaces", () => {
    assert.equal(sameNumber("F-2026-000001", " f-2026-000001 "), true);
  });

  it("tells two numbers apart", () => {
    assert.equal(sameNumber("F-2026-000001", "F-2026-000002"), false);
  });
});

describe("canRetry", () => {
  it("allows only the submissions that ended badly", () => {
    assert.equal(canRetry("FAILED"), true);
    assert.equal(canRetry("REJECTED"), true);
    for (const status of ["PENDING", "SENT", "RETRYING", "ACCEPTED"]) {
      assert.equal(canRetry(status), false, status);
    }
  });
});

describe("describeSubmission", () => {
  it("marks an accepted submission as good and not retryable", () => {
    const state = describeSubmission({ status: "ACCEPTED" });
    assert.equal(state.tone, "ok");
    assert.equal(state.retryable, false);
  });

  it("marks a failed submission as an error that can be retried", () => {
    const state = describeSubmission({ status: "FAILED" });
    assert.equal(state.tone, "error");
    assert.equal(state.retryable, true);
  });

  it("does not break with a status it does not know", () => {
    assert.equal(describeSubmission({ status: "NEW" }).label, "NEW");
  });
});

describe("describeVerification", () => {
  it("says how many events were checked when the chain holds", () => {
    const summary = describeVerification({ valid: true, events_checked: 3, first_invalid_sequence: null });
    assert.equal(summary.valid, true);
    assert.match(summary.text, /3 evento/);
  });

  it("says where the chain breaks", () => {
    const summary = describeVerification({ valid: false, events_checked: 4, first_invalid_sequence: 2 });
    assert.equal(summary.valid, false);
    assert.equal(summary.firstInvalidSequence, 2);
    assert.match(summary.text, /evento 2/);
  });
});

describe("errorMessage", () => {
  it("uses the message and the code of the API", () => {
    const body = { error: { code: "SUBMISSION_NOT_RETRYABLE", message: "No se puede reintentar" } };
    assert.equal(errorMessage(409, body), "No se puede reintentar (SUBMISSION_NOT_RETRYABLE)");
  });

  it("explains a service that does not answer", () => {
    assert.match(errorMessage(502, null), /no responde/);
    assert.match(errorMessage(503, null), /no responde/);
  });

  it("falls back to the HTTP status", () => {
    assert.match(errorMessage(500, null), /HTTP 500/);
  });
});

describe("formatAmount", () => {
  it("formats an amount in euros", () => {
    assert.match(formatAmount("380.82"), /380,82\s€/);
  });

  it("returns what is not a number as it came", () => {
    assert.equal(formatAmount("n/a"), "n/a");
  });
});
