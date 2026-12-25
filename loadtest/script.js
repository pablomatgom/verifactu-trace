// Load test of verifactu-trace with k6. It simulates users of the web interface: most of them
// consult documents, a few issue an order, a delivery note and an invoice.
//
//   PROFILE   smoke | normal | peak | overload   (default smoke)
//   BASE_URL  address of the gateway             (default http://localhost:8080)
//   WRITE_RATIO  share of the iterations that issue documents, from 0 to 1 (default 0.2)
//   THINK_TIME   seconds a user waits between two iterations (default 0.5)
//
// Run it with loadtest/run.sh. See docs/carga.md.

import http from "k6/http";
import { check, fail, sleep } from "k6";
import { Counter, Trend } from "k6/metrics";

const BASE_URL = (__ENV.BASE_URL || "http://localhost:8080").replace(/\/$/, "");
const PROFILE = __ENV.PROFILE || "smoke";
const WRITE_RATIO = Number(__ENV.WRITE_RATIO || 0.2);
const THINK_TIME = Number(__ENV.THINK_TIME || 0.5);

// Each profile is a list of stages: for how long the number of virtual users goes to a target.
const PROFILES = {
  // One user, to check that the script and the system work before loading anything.
  smoke: [
    { duration: "2s", target: 1 },
    { duration: "28s", target: 1 },
  ],
  // What the system should carry without effort.
  normal: [
    { duration: "30s", target: 10 },
    { duration: "2m", target: 10 },
    { duration: "15s", target: 0 },
  ],
  // A spike of demand, several times the normal load.
  peak: [
    { duration: "1m", target: 50 },
    { duration: "2m", target: 50 },
    { duration: "15s", target: 0 },
  ],
  // The load grows until the system stops answering well, to see where and how it fails.
  overload: [
    { duration: "1m", target: 50 },
    { duration: "1m", target: 100 },
    { duration: "1m", target: 200 },
    { duration: "1m", target: 400 },
    { duration: "30s", target: 0 },
  ],
};

if (!PROFILES[PROFILE]) {
  fail(`PROFILE must be one of ${Object.keys(PROFILES).join(", ")}, not "${PROFILE}"`);
}

// The goals the system must meet. The overload profile has none: its purpose is to look at what
// happens when they are not met, so a failed threshold would say nothing new.
const THRESHOLDS =
  PROFILE === "overload"
    ? {}
    : {
        http_req_failed: ["rate<0.01"],
        http_req_duration: ["p(95)<500", "p(99)<1500"],
        // A document has to be visible in the traceability a few seconds after it is issued.
        event_visibility_ms: ["p(95)<3000"],
      };

export const options = {
  scenarios: {
    users: { executor: "ramping-vus", startVUs: 0, stages: PROFILES[PROFILE], gracefulRampDown: "10s" },
  },
  thresholds: THRESHOLDS,
  // k6 prints p(90) and p(95) by default; the report also needs p(99).
  summaryTrendStats: ["avg", "min", "med", "p(90)", "p(95)", "p(99)", "max"],
  tags: { profile: PROFILE },
};

// How long a document takes to be visible in the traceability, which is fed through Redis.
const eventVisibility = new Trend("event_visibility_ms", true);
const issued = new Counter("invoices_issued");
const incomplete = new Counter("flows_incomplete");

// Successful answers are the 2xx and 3xx. Anything else counts in http_req_failed.
http.setResponseCallback(http.expectedStatuses({ min: 200, max: 399 }));

const JSON_HEADERS = { "Content-Type": "application/json" };

function call(method, path, body, name, params = {}) {
  return http.request(method, `${BASE_URL}${path}`, body ? JSON.stringify(body) : null, {
    headers: JSON_HEADERS,
    // One name per endpoint, not per URL, or every document would be a series of its own.
    tags: { name },
    ...params,
  });
}

// Issues an order, delivers it and invoices it. Returns the ids, or null if a step fails.
function issueInvoice(label) {
  const order = call(
    "POST",
    "/api/v1/orders",
    {
      customer: { name: `Carga ${label} S.L.`, tax_id: "B00000000" },
      lines: [
        { description: "Widget", quantity: 4, unit_price: 10.5, vat_rate: 21 },
        { description: "Service", quantity: 1, unit_price: 99.99, vat_rate: 10 },
      ],
    },
    "POST /orders",
  );
  if (!check(order, { "order issued": (r) => r.status === 201 })) return null;
  const orderId = order.json("id");

  const note = call(
    "POST",
    "/api/v1/delivery-notes",
    {
      order_id: orderId,
      lines: [
        { order_line: 1, quantity: 4 },
        { order_line: 2, quantity: 1 },
      ],
    },
    "POST /delivery-notes",
  );
  if (!check(note, { "delivery note issued": (r) => r.status === 201 })) return null;

  const invoice = call(
    "POST",
    "/api/v1/invoices",
    { delivery_note_id: note.json("id") },
    "POST /invoices",
  );
  if (!check(invoice, { "invoice issued": (r) => r.status === 201 })) return null;

  issued.add(1);
  return { orderId, invoiceId: invoice.json("id") };
}

// The events of an invoice reach the traceability through Redis, a moment after it is issued.
// Waits until the verification answers, and measures how long it took. A 404 while waiting is
// expected, so it does not count as a failed request.
function waitForVerification(invoiceId) {
  const started = Date.now();
  for (let attempt = 0; attempt < 20; attempt++) {
    const response = call(
      "GET",
      `/api/v1/traceability/documents/${invoiceId}/verification`,
      null,
      "GET /traceability/verification",
      { responseCallback: http.expectedStatuses(200, 404) },
    );
    if (response.status === 200) {
      eventVisibility.add(Date.now() - started);
      check(response, { "the chain is valid": (r) => r.json("valid") === true });
      return true;
    }
    sleep(0.25);
  }
  incomplete.add(1);
  return false;
}

// A document that exists, for the users that only consult. Created once, before the load.
export function setup() {
  const seed = issueInvoice("seed");
  if (!seed) fail(`could not issue the seed invoice: is the system up at ${BASE_URL}?`);
  if (!waitForVerification(seed.invoiceId)) fail("the seed invoice did not reach the traceability");
  return seed;
}

function write() {
  const ids = issueInvoice(`${__VU}-${__ITER}`);
  if (!ids) return;
  waitForVerification(ids.invoiceId);
}

const READS = [
  // The web interface lists documents most of all.
  [0.4, () => call("GET", "/api/v1/documents?type=INVOICE&size=20", null, "GET /documents")],
  [0.2, (seed) => call("GET", `/api/v1/documents/${seed.invoiceId}`, null, "GET /documents/{id}")],
  [
    0.15,
    (seed) =>
      call(
        "GET",
        `/api/v1/traceability/documents/${seed.invoiceId}/verification`,
        null,
        "GET /traceability/verification",
      ),
  ],
  [
    0.15,
    (seed) =>
      call(
        "GET",
        `/api/v1/traceability/documents/${seed.invoiceId}/chain`,
        null,
        "GET /traceability/chain",
      ),
  ],
  [0.1, () => call("GET", "/api/v1/submissions?size=20", null, "GET /submissions")],
];

function read(seed) {
  let pick = Math.random();
  for (const [weight, action] of READS) {
    pick -= weight;
    if (pick <= 0) {
      const response = action(seed);
      check(response, { "consulted": (r) => r.status === 200 });
      return;
    }
  }
}

export default function (seed) {
  if (Math.random() < WRITE_RATIO) {
    write();
  } else {
    read(seed);
  }
  sleep(THINK_TIME);
}
