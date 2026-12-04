import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import {
  MaterialsLogic,
  maxFileSize,
  type Extraction,
  type Material,
  type MaterialsFilterOptions,
} from "../utils/materials.ts";
import {
  DuplicateMaterialError,
  SupabaseMaterials,
  formatSize,
} from "../app/study-materials/materials-supabase.ts";

const validExtraction: Extraction = {
  title: "Cells",
  kind: "notes",
  summary: "Cell structure",
  sections: [{ heading: "ATP", content: "Energy carrier" }],
  key_terms: [{ term: "ATP", definition: "Energy carrier" }],
};

const originalCreateClient = SupabaseMaterials.createClient;

type QueryResult = { data: unknown; error: { message: string } | null };

function mockQuery(result: QueryResult) {
  const api: Record<string, unknown> = {};
  const self = () => api;
  api.select = self;
  api.order = self;
  api.insert = self;
  api.eq = self;
  api.delete = self;
  api.returns = () => Promise.resolve(result);
  api.single = () => Promise.resolve(result);
  api.maybeSingle = () => Promise.resolve(result);
  return api;
}

function useMockClient(options: {
  fromResult?: QueryResult;
  rpcResult?: QueryResult;
  invoke?: (name: string, options: { body: FormData }) => Promise<{
    data: unknown;
    error: { context?: unknown; message?: string } | null;
  }>;
  /** Defaults to a signed-in user; pass null to simulate signed out. */
  user?: { id: string } | null;
  authError?: { message: string } | null;
  storageError?: { message: string } | null;
}) {
  const fromResult = options.fromResult ?? { data: [], error: null };
  const rpcResult = options.rpcResult ?? { data: null, error: null };
  const user = options.user === undefined ? { id: "user-1" } : options.user;
  SupabaseMaterials.createClient = (() => ({
    from() {
      return mockQuery(fromResult);
    },
    rpc() {
      return Promise.resolve(rpcResult);
    },
    auth: {
      getUser() {
        return Promise.resolve({ data: { user }, error: options.authError ?? null });
      },
    },
    storage: {
      from() {
        return {
          remove: async () => ({ error: options.storageError ?? null }),
        };
      },
    },
    functions: {
      invoke: options.invoke ?? (async () => ({ data: null, error: null })),
    },
  })) as unknown as typeof SupabaseMaterials.createClient;
}

afterEach(() => {
  SupabaseMaterials.createClient = originalCreateClient;
});

test("normalizeTag trims and collapses whitespace", () => {
  assert.equal(MaterialsLogic.normalizeTag("  midterm   review  "), "midterm review");
  assert.equal(MaterialsLogic.normalizeTag("\tunit-1\n"), "unit-1");
});

test("canAddTag accepts new tags and rejects blank, long, duplicate, and over-limit tags", () => {
  assert.deepEqual(MaterialsLogic.canAddTag([], "  Biology  "), { ok: true, tag: "Biology" });
  assert.deepEqual(MaterialsLogic.canAddTag([], "   "), { ok: false });
  assert.deepEqual(
    MaterialsLogic.canAddTag([], "x".repeat(41)),
    { ok: false, error: "Each tag must be 40 characters or fewer." },
  );
  assert.deepEqual(
    MaterialsLogic.canAddTag(["Biology"], "biology"),
    { ok: false, clearDraft: true },
  );
  assert.deepEqual(
    MaterialsLogic.canAddTag(Array.from({ length: 20 }, (_, i) => `tag-${i}`), "extra"),
    { ok: false, error: "A file can have at most 20 tags." },
  );
});

test("validateExtraction requires title, summary, and complete sections", () => {
  assert.deepEqual(MaterialsLogic.validateExtraction(validExtraction), { ok: true });
  assert.deepEqual(
    MaterialsLogic.validateExtraction({ ...validExtraction, title: "  " }),
    { ok: false, error: "Add a title, summary, and text for every section before saving." },
  );
  assert.deepEqual(
    MaterialsLogic.validateExtraction({
      ...validExtraction,
      sections: [{ heading: "ATP", content: "" }],
    }),
    { ok: false, error: "Add a title, summary, and text for every section before saving." },
  );
});

test("supabaseUpdateFileTags returns saved tags from the mock RPC", async () => {
  useMockClient({ rpcResult: { data: ["midterm", "cells"], error: null } });
  assert.deepEqual(
    await SupabaseMaterials.supabaseUpdateFileTags("file-1", ["midterm", "cells"]),
    ["midterm", "cells"],
  );
});

test("supabaseSendFile sends the file to the upload function and returns its record", async () => {
  const file = new File(["notes"], "lecture.pdf", { type: "application/pdf" });
  const uploaded = { id: "file-1", path: "user-1/file-1/source.pdf" };
  useMockClient({ invoke: async (name, { body }) => {
    assert.equal(name, "upload-study-material");
    assert.equal(body.get("file"), file);
    return { data: uploaded, error: null };
  } });

  assert.deepEqual(await SupabaseMaterials.supabaseSendFile(file), uploaded);
});

test("supabaseSendFile distinguishes duplicates from retryable upload failures", async () => {
  const file = new File(["notes"], "lecture.pdf");
  let status = 409;
  useMockClient({ invoke: async () => ({
    data: null,
    error: { context: Response.json({ error: "Upload rejected." }, { status }) },
  }) });

  await assert.rejects(() => SupabaseMaterials.supabaseSendFile(file), {
    constructor: DuplicateMaterialError,
    message: "Upload rejected.",
  });

  status = 502;
  await assert.rejects(() => SupabaseMaterials.supabaseSendFile(file), {
    constructor: Error,
    message: "Upload rejected.",
  });
});

// MaterialsLogic: edge cases

test("canAddTag accepts a tag of exactly 40 characters", () => {
  const tag = "x".repeat(40);
  assert.deepEqual(MaterialsLogic.canAddTag([], tag), { ok: true, tag });
  assert.deepEqual(MaterialsLogic.canAddTag([], `  ${tag}  `), { ok: true, tag });
});

test("canAddTag reports a duplicate before the tag limit when the list is full", () => {
  const full = ["Biology", ...Array.from({ length: 19 }, (_, i) => `tag-${i}`)];
  assert.equal(full.length, 20);
  assert.deepEqual(MaterialsLogic.canAddTag(full, "biology"), { ok: false, clearDraft: true });
});

test("validateExtraction accepts an extraction with no sections", () => {
  assert.deepEqual(MaterialsLogic.validateExtraction({ ...validExtraction, sections: [] }), { ok: true });
});

test("validateExtraction rejects one incomplete section among several", () => {
  const result = MaterialsLogic.validateExtraction({
    ...validExtraction,
    sections: [
      { heading: "ATP", content: "Energy carrier" },
      { heading: "Cells", content: "Basic unit of life" },
      { heading: "   ", content: "Missing heading" },
    ],
  });
  assert.deepEqual(result, {
    ok: false,
    error: "Add a title, summary, and text for every section before saving.",
  });
});

// MaterialsLogic: filterAndSortMaterials

function makeMaterial(overrides: Partial<Material> = {}): Material {
  return {
    id: "m1",
    name: "notes.pdf",
    storagePath: "user-1/m1/source.pdf",
    size: "1 KB",
    courseId: null,
    course: "Unassigned",
    tags: [],
    added: "12/1/2026",
    status: "ready",
    content: null,
    error: null,
    attempts: 0,
    ...overrides,
  };
}

function filterOptions(overrides: Partial<MaterialsFilterOptions> = {}): MaterialsFilterOptions {
  return { courseFilter: "all", courseSort: "newest", tagFilter: "", ...overrides };
}

const library = [
  makeMaterial({ id: "a", courseId: "c-bio", course: "Biology", tags: ["Midterm", "Cells"] }),
  makeMaterial({ id: "b", courseId: "c-chem", course: "chemistry", tags: ["Final"] }),
  makeMaterial({ id: "c", courseId: null, course: "Unassigned", tags: [] }),
  makeMaterial({ id: "d", courseId: "c-bio", course: "Biology", tags: ["Midterm review"] }),
];

function ids(materials: Material[]) {
  return materials.map(material => material.id);
}

test("filterAndSortMaterials returns every material in order for the all filter", () => {
  assert.deepEqual(ids(MaterialsLogic.filterAndSortMaterials(library, filterOptions())), ["a", "b", "c", "d"]);
});

test("filterAndSortMaterials keeps only materials without a course for unassigned", () => {
  const result = MaterialsLogic.filterAndSortMaterials(library, filterOptions({ courseFilter: "unassigned" }));
  assert.deepEqual(ids(result), ["c"]);
});

test("filterAndSortMaterials keeps only the selected course", () => {
  const result = MaterialsLogic.filterAndSortMaterials(library, filterOptions({ courseFilter: "c-bio" }));
  assert.deepEqual(ids(result), ["a", "d"]);
  assert.deepEqual(
    MaterialsLogic.filterAndSortMaterials(library, filterOptions({ courseFilter: "missing-course" })),
    [],
  );
});

test("filterAndSortMaterials matches tag text case-insensitively as a substring", () => {
  assert.deepEqual(
    ids(MaterialsLogic.filterAndSortMaterials(library, filterOptions({ tagFilter: "MID" }))),
    ["a", "d"],
  );
  assert.deepEqual(
    ids(MaterialsLogic.filterAndSortMaterials(library, filterOptions({ tagFilter: "review" }))),
    ["d"],
  );
});

test("filterAndSortMaterials requires every comma-separated tag to match", () => {
  assert.deepEqual(
    ids(MaterialsLogic.filterAndSortMaterials(library, filterOptions({ tagFilter: "midterm, cells" }))),
    ["a"],
  );
  assert.deepEqual(
    MaterialsLogic.filterAndSortMaterials(library, filterOptions({ tagFilter: "midterm, final" })),
    [],
  );
});

test("filterAndSortMaterials ignores an empty or comma-only tag filter", () => {
  assert.deepEqual(
    ids(MaterialsLogic.filterAndSortMaterials(library, filterOptions({ tagFilter: " , ,, " }))),
    ["a", "b", "c", "d"],
  );
});

test("filterAndSortMaterials sorts by course name ascending and descending", () => {
  assert.deepEqual(
    ids(MaterialsLogic.filterAndSortMaterials(library, filterOptions({ courseSort: "name-asc" }))),
    ["a", "d", "b", "c"],
  );
  assert.deepEqual(
    ids(MaterialsLogic.filterAndSortMaterials(library, filterOptions({ courseSort: "name-desc" }))),
    ["c", "b", "a", "d"],
  );
});

test("filterAndSortMaterials combines the course and tag filters", () => {
  const result = MaterialsLogic.filterAndSortMaterials(
    library,
    filterOptions({ courseFilter: "c-bio", tagFilter: "review" }),
  );
  assert.deepEqual(ids(result), ["d"]);
});

// formatSize

test("formatSize shows at least 1 KB and switches to MB at 1 MB", () => {
  assert.equal(formatSize(0), "1 KB");
  assert.equal(formatSize(1536), "2 KB");
  assert.equal(formatSize(1024 * 1024), "1.0 MB");
});

// SupabaseMaterials: loading

test("supabaseLoadCourses throws a friendly error and treats null data as empty", async () => {
  useMockClient({ fromResult: { data: null, error: { message: "boom" } } });
  await assert.rejects(
    () => SupabaseMaterials.supabaseLoadCourses(),
    { message: "Could not load your courses. Please refresh and try again." },
  );

  useMockClient({ fromResult: { data: null, error: null } });
  assert.deepEqual(await SupabaseMaterials.supabaseLoadCourses(), []);
});

test("supabaseLoadMaterials maps rows and fills in defaults", async () => {
  const createdAt = "2026-12-01T10:00:00Z";
  useMockClient({
    fromResult: {
      data: [
        {
          id: "f1",
          course_id: null,
          file_name: "a.pdf",
          storage_path: "user-1/f1/a.pdf",
          size_bytes: 500,
          created_at: createdAt,
          tags: null,
          courses: null,
          file_extractions: null,
        },
        {
          id: "f2",
          course_id: "c1",
          file_name: "b.pdf",
          storage_path: "user-1/f2/b.pdf",
          size_bytes: 3 * 1024 * 1024,
          created_at: createdAt,
          tags: ["midterm"],
          courses: { name: "Biology" },
          file_extractions: {
            status: "ready",
            content: validExtraction,
            error: null,
            updated_at: createdAt,
            attempts: 2,
          },
        },
      ],
      error: null,
    },
  });

  const [first, second] = await SupabaseMaterials.supabaseLoadMaterials();
  const added = new Date(createdAt).toLocaleDateString();
  assert.deepEqual(first, {
    id: "f1",
    name: "a.pdf",
    storagePath: "user-1/f1/a.pdf",
    size: "1 KB",
    added,
    courseId: null,
    course: "Unassigned",
    tags: [],
    status: "uploaded",
    content: null,
    error: null,
    attempts: 0,
  });
  assert.deepEqual(second, {
    id: "f2",
    name: "b.pdf",
    storagePath: "user-1/f2/b.pdf",
    size: "3.0 MB",
    added,
    courseId: "c1",
    course: "Biology",
    tags: ["midterm"],
    status: "ready",
    content: validExtraction,
    error: null,
    attempts: 2,
  });
});

test("supabaseLoadMaterials marks processing that stalled for over 3 minutes as failed", async () => {
  const row = (id: string, updatedAt: string) => ({
    id,
    course_id: null,
    file_name: `${id}.pdf`,
    storage_path: `user-1/${id}/source.pdf`,
    size_bytes: 1024,
    created_at: "2026-12-01T10:00:00Z",
    tags: [],
    courses: null,
    file_extractions: { status: "processing", content: null, error: null, updated_at: updatedAt, attempts: 1 },
  });
  useMockClient({
    fromResult: {
      data: [
        row("stalled", new Date(Date.now() - 10 * 60_000).toISOString()),
        row("active", new Date(Date.now() - 10_000).toISOString()),
      ],
      error: null,
    },
  });

  const [stalled, active] = await SupabaseMaterials.supabaseLoadMaterials();
  assert.equal(stalled.status, "failed");
  assert.equal(stalled.error, "Processing was interrupted. Please retry.");
  assert.equal(active.status, "processing");
  assert.equal(active.error, null);
});

test("supabaseLoadMaterials throws a friendly error when the query fails", async () => {
  useMockClient({ fromResult: { data: null, error: { message: "boom" } } });
  await assert.rejects(
    () => SupabaseMaterials.supabaseLoadMaterials(),
    { message: "Could not load your library. Please refresh and try again." },
  );
});

// SupabaseMaterials: upload failures

test("supabaseSendFile uses a default message for a duplicate response without one", async () => {
  useMockClient({ invoke: async () => ({
    data: null,
    error: { context: Response.json({}, { status: 409 }) },
  }) });

  await assert.rejects(() => SupabaseMaterials.supabaseSendFile(new File(["notes"], "a.pdf")), {
    constructor: DuplicateMaterialError,
    message: "This file is already in your library.",
  });
});

test("supabaseSendFile falls back to a generic message when the error has no usable body", async () => {
  const file = new File(["notes"], "a.pdf");
  const generic = { constructor: Error, message: "Could not upload this file. Please try again." };

  useMockClient({ invoke: async () => ({
    data: null,
    error: { context: new Response("not json", { status: 500 }) },
  }) });
  await assert.rejects(() => SupabaseMaterials.supabaseSendFile(file), generic);

  useMockClient({ invoke: async () => ({ data: null, error: { message: "network down" } }) });
  await assert.rejects(() => SupabaseMaterials.supabaseSendFile(file), generic);
});

test("supabaseSendFile rejects a success response that is missing the file id or path", async () => {
  const file = new File(["notes"], "a.pdf");
  const generic = { message: "Could not upload this file. Please try again." };

  useMockClient({ invoke: async () => ({ data: { id: "file-1" }, error: null }) });
  await assert.rejects(() => SupabaseMaterials.supabaseSendFile(file), generic);

  useMockClient({ invoke: async () => ({ data: null, error: null }) });
  await assert.rejects(() => SupabaseMaterials.supabaseSendFile(file), generic);
});

// SupabaseMaterials: delete

test("supabaseDeleteFile returns null when the row and storage file are removed", async () => {
  useMockClient({ fromResult: { data: { id: "file-1" }, error: null } });
  assert.equal(await SupabaseMaterials.supabaseDeleteFile("file-1", "user-1/file-1/source.pdf"), null);
});

test("supabaseDeleteFile throws when the database delete fails", async () => {
  useMockClient({ fromResult: { data: null, error: { message: "permission denied" } } });
  await assert.rejects(
    () => SupabaseMaterials.supabaseDeleteFile("file-1", "path"),
    { message: "Could not delete this material: permission denied" },
  );
});

test("supabaseDeleteFile throws when no row was deleted", async () => {
  useMockClient({ fromResult: { data: null, error: null } });
  await assert.rejects(
    () => SupabaseMaterials.supabaseDeleteFile("file-1", "path"),
    { message: "Could not delete this material. It may have already been removed." },
  );
});

test("supabaseDeleteFile returns a warning when only the storage cleanup fails", async () => {
  useMockClient({
    fromResult: { data: { id: "file-1" }, error: null },
    storageError: { message: "bucket unavailable" },
  });
  const warning = await SupabaseMaterials.supabaseDeleteFile("file-1", "user-1/file-1/source.pdf");
  assert.ok(warning?.includes("removed from your library"));
  assert.ok(warning?.includes("bucket unavailable"));
});

// SupabaseMaterials: add course

test("supabaseAddCourse requires a signed-in user", async () => {
  const signedOut = { message: "Please sign in before adding a course." };

  useMockClient({ user: null });
  await assert.rejects(() => SupabaseMaterials.supabaseAddCourse("Biology"), signedOut);

  useMockClient({ authError: { message: "session expired" } });
  await assert.rejects(() => SupabaseMaterials.supabaseAddCourse("Biology"), signedOut);
});

test("supabaseAddCourse reports insert errors and empty results", async () => {
  useMockClient({ fromResult: { data: null, error: { message: "duplicate course" } } });
  await assert.rejects(
    () => SupabaseMaterials.supabaseAddCourse("Biology"),
    { message: "Could not add this course: duplicate course" },
  );

  useMockClient({ fromResult: { data: null, error: null } });
  await assert.rejects(
    () => SupabaseMaterials.supabaseAddCourse("Biology"),
    { message: "Could not add this course. Please try again." },
  );
});

// SupabaseMaterials: process material

test("supabaseProcessMaterial returns the extraction result", async () => {
  const extraction = { status: "ready", content: validExtraction, error: null, attempts: 1 };
  useMockClient({ invoke: async name => {
    assert.equal(name, "process-study-material");
    return { data: { extraction }, error: null };
  } });
  assert.deepEqual(await SupabaseMaterials.supabaseProcessMaterial("file-1"), extraction);
});

test("supabaseProcessMaterial surfaces the server message or a default", async () => {
  useMockClient({ invoke: async () => ({
    data: null,
    error: { context: Response.json({ error: "Extraction limit reached." }, { status: 429 }) },
  }) });
  await assert.rejects(
    () => SupabaseMaterials.supabaseProcessMaterial("file-1"),
    { message: "Extraction limit reached." },
  );

  useMockClient({ invoke: async () => ({ data: null, error: { message: "network down" } }) });
  await assert.rejects(
    () => SupabaseMaterials.supabaseProcessMaterial("file-1"),
    { message: "Could not process this material. Please retry." },
  );
});

test("supabaseProcessMaterial rejects a response without an extraction", async () => {
  useMockClient({ invoke: async () => ({ data: {}, error: null }) });
  await assert.rejects(
    () => SupabaseMaterials.supabaseProcessMaterial("file-1"),
    { message: "No processing result was returned. Please retry." },
  );
});

// MaterialsLogic: validateFile

function fileOfSize(name: string, size: number) {
  return new File([new Uint8Array(size)], name);
}

test("validateFile accepts the allowed extensions in any letter case", () => {
  for (const name of ["a.pdf", "a.doc", "a.docx", "a.jpg", "a.jpeg", "a.png", "NOTES.PDF", "scan.JpEg"]) {
    assert.deepEqual(MaterialsLogic.validateFile(fileOfSize(name, 10)), { ok: true }, name);
  }
});

test("validateFile rejects unsupported or missing extensions", () => {
  for (const name of ["notes.txt", "archive.zip", "README", "report.pdf.exe"]) {
    assert.equal(MaterialsLogic.validateFile(fileOfSize(name, 10)).ok, false, name);
  }
});

test("validateFile rejects empty files", () => {
  assert.equal(MaterialsLogic.validateFile(fileOfSize("empty.pdf", 0)).ok, false);
});

test("validateFile allows exactly 2 MB and rejects anything larger", () => {
  assert.deepEqual(MaterialsLogic.validateFile(fileOfSize("limit.pdf", maxFileSize)), { ok: true });
  assert.equal(MaterialsLogic.validateFile(fileOfSize("big.pdf", maxFileSize + 1)).ok, false);
});

test("validateFile names the rejected file in the reason", () => {
  const result = MaterialsLogic.validateFile(fileOfSize("notes.txt", 10));
  assert.equal(result.ok, false);
  assert.ok(!result.ok && result.reason.startsWith("notes.txt:"));
});
