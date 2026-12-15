import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  MAX_REASON,
  buildHash,
  buildOrder,
  buildQuantities,
  documentActions,
  estimateTotals,
  formatDate,
  isInvoice,
  pageCount,
  pageWindow,
  parseNumber,
  parseRoute,
  toCsv,
  validateReason,
} from "../public/lib.js";

describe("parseRoute and buildHash", () => {
  it("splits the path and the filters", () => {
    const route = parseRoute("#/documentos/abc?type=INVOICE&page=2");
    assert.deepEqual(route.path, ["documentos", "abc"]);
    assert.deepEqual(route.query, { type: "INVOICE", page: "2" });
  });

  it("reads the empty address as the panel", () => {
    assert.deepEqual(parseRoute("").path, []);
    assert.deepEqual(parseRoute("#/").path, []);
  });

  it("leaves out the filters that are empty", () => {
    assert.equal(buildHash(["documentos"], { type: "INVOICE", customer: "", page: 1 }), "#/documentos?type=INVOICE&page=1");
    assert.equal(buildHash(["envios"], {}), "#/envios");
  });

  it("gives back what it was given", () => {
    const hash = buildHash(["documentos"], { customer: "Acme & Hijos" });
    assert.equal(parseRoute(hash).query.customer, "Acme & Hijos");
  });
});

describe("pagination", () => {
  it("counts at least one page", () => {
    assert.equal(pageCount(0, 20), 1);
    assert.equal(pageCount(41, 20), 3);
  });

  it("offers the first, the last and the ones around the current", () => {
    assert.deepEqual(pageWindow(1, 3), [1, 2, 3]);
    assert.deepEqual(pageWindow(10, 20), [1, 8, 9, 10, 11, 12, 20]);
  });
});

describe("parseNumber", () => {
  it("accepts a comma or a dot", () => {
    assert.equal(parseNumber("10,5"), 10.5);
    assert.equal(parseNumber(" 10.5 "), 10.5);
  });

  it("rejects what is not a number", () => {
    assert.ok(Number.isNaN(parseNumber("")));
    assert.ok(Number.isNaN(parseNumber("abc")));
    assert.ok(Number.isNaN(parseNumber("1e3")));
  });
});

describe("estimateTotals", () => {
  it("adds the base and the VAT of the lines", () => {
    const totals = estimateTotals([
      { quantity: 4, unit_price: 10.5, vat_rate: 21 },
      { quantity: 100, unit_price: 0.25, vat_rate: 21 },
    ]);
    assert.deepEqual(totals, { net: 67, vat: 14.07, total: 81.07 });
  });

  it("ignores a line that is not filled in yet", () => {
    assert.deepEqual(estimateTotals([{ quantity: NaN, unit_price: 1, vat_rate: 21 }]), { net: 0, vat: 0, total: 0 });
  });
});

const line = (overrides = {}) => ({ description: "Widget", quantity: "2", unit_price: "10,5", vat_rate: "", ...overrides });

describe("buildOrder", () => {
  it("builds the body of the request, with 21 % VAT by default", () => {
    const { errors, body } = buildOrder({ name: " Acme ", taxId: "B1", lines: [line()] });
    assert.deepEqual(errors, []);
    assert.deepEqual(body, {
      customer: { name: "Acme", tax_id: "B1" },
      lines: [{ description: "Widget", quantity: 2, unit_price: 10.5, vat_rate: 21 }],
    });
  });

  it("reports every problem, with the line it belongs to", () => {
    const { errors } = buildOrder({
      name: "",
      taxId: "",
      lines: [line({ description: "", quantity: "0", unit_price: "-1", vat_rate: "101" })],
    });
    assert.equal(errors.length, 6);
    assert.ok(errors.some((text) => text.startsWith("Línea 1: la cantidad")));
  });

  it("rejects a price with more than two decimals and a quantity with more than three", () => {
    const { errors } = buildOrder({ name: "A", taxId: "B", lines: [line({ unit_price: "1,234", quantity: "1,2345" })] });
    assert.equal(errors.length, 2);
  });

  it("asks for at least one line", () => {
    assert.deepEqual(buildOrder({ name: "A", taxId: "B", lines: [] }).errors, ["El pedido necesita al menos una línea."]);
  });
});

describe("buildQuantities", () => {
  it("leaves out the lines at zero or empty", () => {
    const { errors, lines } = buildQuantities(
      [
        { position: 1, value: "4" },
        { position: 2, value: "0" },
        { position: 3, value: "" },
        { position: 4, value: "1,5" },
      ],
      "order_line",
    );
    assert.deepEqual(errors, []);
    assert.deepEqual(lines, [
      { order_line: 1, quantity: 4 },
      { order_line: 4, quantity: 1.5 },
    ]);
  });

  it("reports a quantity that is not valid", () => {
    assert.equal(buildQuantities([{ position: 2, value: "x" }], "order_line").errors.length, 1);
    assert.equal(buildQuantities([{ position: 2, value: "-1" }], "order_line").errors.length, 1);
  });
});

describe("validateReason", () => {
  it("asks for a reason that is not empty or too long", () => {
    assert.ok(validateReason("   "));
    assert.ok(validateReason("x".repeat(MAX_REASON + 1)));
    assert.equal(validateReason("Devolución"), null);
  });
});

describe("documentActions", () => {
  it("offers what the API allows for each kind of document", () => {
    assert.deepEqual(documentActions({ type: "ORDER", status: "ISSUED" }), ["deliver", "cancel"]);
    assert.deepEqual(documentActions({ type: "DELIVERY_NOTE", status: "ISSUED" }), ["invoice", "cancel"]);
    assert.deepEqual(documentActions({ type: "INVOICE", status: "ISSUED" }), ["correct"]);
  });

  it("never offers to cancel an invoice, a corrective invoice or a cancelled document", () => {
    assert.ok(!documentActions({ type: "INVOICE", status: "ISSUED" }).includes("cancel"));
    assert.deepEqual(documentActions({ type: "CORRECTIVE_INVOICE", status: "ISSUED" }), []);
    assert.deepEqual(documentActions({ type: "ORDER", status: "CANCELLED" }), []);
  });
});

describe("isInvoice", () => {
  it("is true for invoices and corrective invoices only", () => {
    assert.equal(isInvoice({ type: "INVOICE" }), true);
    assert.equal(isInvoice({ type: "CORRECTIVE_INVOICE" }), true);
    assert.equal(isInvoice({ type: "ORDER" }), false);
  });
});

describe("formatDate", () => {
  it("writes the date as day, month and year", () => {
    assert.equal(formatDate("2026-10-14"), "14/10/2026");
    assert.equal(formatDate(""), "");
  });
});

describe("toCsv", () => {
  it("separates with semicolons and starts with a byte-order mark", () => {
    const csv = toCsv(["Número", "Total"], [["F-1", 25.41]]);
    assert.ok(csv.startsWith("﻿Número;Total\r\n"));
    assert.ok(csv.endsWith("F-1;25.41\r\n"));
  });

  it("quotes the cells with a separator or a quote", () => {
    assert.ok(toCsv(["a"], [['Acme; "Hijos"']]).includes('"Acme; ""Hijos"""'));
  });

  it("defuses a cell that a spreadsheet would run as a formula", () => {
    assert.ok(toCsv(["a"], [["=1+1"]]).includes("'=1+1"));
    assert.ok(toCsv(["a"], [[-25.41]]).includes("-25.41"));
  });
});
