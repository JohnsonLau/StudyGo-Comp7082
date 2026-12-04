import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { MaterialsLogic, type Extraction } from "../utils/materials.ts";
import { DuplicateMaterialError, SupabaseMaterials } from "../app/study-materials/materials-supabase.ts";
import { FakeSupabase, type Row } from "./support/fake-supabase.ts";

// Feature tests: a student builds up their study-materials library. These run the
// real SupabaseMaterials functions and MaterialsLogic rules in order; the database,
// storage, and edge functions are replaced by FakeSupabase handlers, so SQL, RLS,
// and the real upload/extraction logic are not exercised here.

const originalCreateClient = SupabaseMaterials.createClient;

afterEach(() => {
  SupabaseMaterials.createClient = originalCreateClient;
});

const extraction: Extraction = {
  title: "Cells",
  kind: "notes",
  summary: "Cell structure",
  sections: [{ heading: "ATP", content: "Energy carrier" }],
  key_terms: [{ term: "ATP", definition: "Energy carrier" }],
};

function startLibrary() {
  const fake = new FakeSupabase({ id: "student-1" }, { courses: [], files: [] });
  const fileFor = (id: unknown): Row | undefined => fake.tables.files.find(file => file.id === id);

  fake.functionHandlers.set("upload-study-material", body => {
    const file = (body as FormData).get("file") as File;
    if (fake.tables.files.some(row => row.file_name === file.name)) {
      return {
        data: null,
        error: { context: Response.json({ error: "This file is already in your library." }, { status: 409 }) },
      };
    }
    const id = crypto.randomUUID();
    const path = `student-1/${id}/source.pdf`;
    fake.tables.files.push({
      id,
      course_id: null,
      file_name: file.name,
      storage_path: path,
      size_bytes: file.size,
      created_at: new Date().toISOString(),
      tags: [],
      courses: null,
      file_extractions: null,
    });
    return { data: { id, path }, error: null };
  });

  fake.functionHandlers.set("process-study-material", body => {
    const file = fileFor((body as { file_id: string }).file_id);
    if (!file) {
      return { data: null, error: { context: Response.json({ error: "File not found." }, { status: 404 }) } };
    }
    file.file_extractions = {
      status: "ready",
      content: extraction,
      error: null,
      updated_at: new Date().toISOString(),
      attempts: 1,
    };
    return { data: { extraction: { status: "ready", content: extraction, error: null, attempts: 1 } }, error: null };
  });

  fake.handlers.set("update_file_extraction_content", args => {
    const current = fileFor(args.p_file_id)?.file_extractions as Row | null | undefined;
    if (!current) return { data: null, error: { message: "No extraction for this file." } };
    current.content = args.p_content;
    return { data: null, error: null };
  });

  fake.handlers.set("update_file_tags", args => {
    const file = fileFor(args.p_file_id);
    if (!file) return { data: null, error: { message: "File not found." } };
    file.tags = args.p_tags;
    return { data: file.tags, error: null };
  });

  fake.handlers.set("assign_file_course", args => {
    const file = fileFor(args.p_file_id);
    if (!file) return { data: null, error: { message: "File not found." } };
    const course = fake.tables.courses.find(row => row.id === args.p_course_id);
    file.course_id = args.p_course_id;
    file.courses = course ? { name: course.name } : null;
    return { data: null, error: null };
  });

  SupabaseMaterials.createClient = (() => fake.asClient()) as unknown as typeof SupabaseMaterials.createClient;
  return fake;
}

const notes = () => new File(["notes"], "cells.pdf", { type: "application/pdf" });

test("a student adds a course, uploads and processes a note, edits and tags it, and finds it with the filters", async () => {
  startLibrary();
  const file = notes();
  assert.deepEqual(MaterialsLogic.validateFile(file), { ok: true });

  const course = await SupabaseMaterials.supabaseAddCourse("Biology");
  assert.equal(course.name, "Biology");

  const uploaded = await SupabaseMaterials.supabaseSendFile(file);
  let [material] = await SupabaseMaterials.supabaseLoadMaterials();
  assert.equal(material.id, uploaded.id);
  assert.equal(material.status, "uploaded");
  assert.equal(material.course, "Unassigned");

  const processed = await SupabaseMaterials.supabaseProcessMaterial(uploaded.id);
  assert.equal(processed.status, "ready");
  assert.ok(processed.content);

  // Edit the generated summary: validation passes, then the change is saved.
  const edited: Extraction = { ...processed.content, title: "Cell biology" };
  assert.deepEqual(MaterialsLogic.validateExtraction(edited), { ok: true });
  await SupabaseMaterials.supabaseUpdateFileSummary(uploaded.id, edited);

  // Tag it: the tag rules approve a new tag, which is then saved.
  const tag = MaterialsLogic.canAddTag(material.tags, "  Midterm  ");
  if (!tag.ok) throw new Error("expected the tag to be accepted");
  assert.deepEqual(await SupabaseMaterials.supabaseUpdateFileTags(uploaded.id, [tag.tag]), ["Midterm"]);

  await SupabaseMaterials.supabaseAssignFileCourse(uploaded.id, course.id);

  const materials = await SupabaseMaterials.supabaseLoadMaterials();
  [material] = materials;
  assert.equal(material.status, "ready");
  assert.equal(material.content?.title, "Cell biology");
  assert.deepEqual(material.tags, ["Midterm"]);
  assert.equal(material.courseId, course.id);
  assert.equal(material.course, "Biology");

  const byCourseAndTag = MaterialsLogic.filterAndSortMaterials(materials, {
    courseFilter: course.id,
    courseSort: "newest",
    tagFilter: "mid",
  });
  assert.deepEqual(byCourseAndTag.map(item => item.id), [uploaded.id]);

  const otherTag = MaterialsLogic.filterAndSortMaterials(materials, {
    courseFilter: "all",
    courseSort: "newest",
    tagFilter: "final",
  });
  assert.deepEqual(otherTag, []);
});

test("uploading the same file twice is rejected and leaves one copy in the library", async () => {
  startLibrary();
  await SupabaseMaterials.supabaseSendFile(notes());

  await assert.rejects(() => SupabaseMaterials.supabaseSendFile(notes()), {
    constructor: DuplicateMaterialError,
    message: "This file is already in your library.",
  });
  assert.equal((await SupabaseMaterials.supabaseLoadMaterials()).length, 1);
});

test("deleting a material removes it from the library and its uploaded file from storage", async () => {
  const fake = startLibrary();
  await SupabaseMaterials.supabaseSendFile(notes());
  const [material] = await SupabaseMaterials.supabaseLoadMaterials();

  assert.equal(await SupabaseMaterials.supabaseDeleteFile(material.id, material.storagePath), null);

  assert.deepEqual(await SupabaseMaterials.supabaseLoadMaterials(), []);
  assert.deepEqual(fake.removedPaths, [material.storagePath]);
});

test("when storage cleanup fails the material is still gone and the student gets a warning", async () => {
  const fake = startLibrary();
  await SupabaseMaterials.supabaseSendFile(notes());
  const [material] = await SupabaseMaterials.supabaseLoadMaterials();
  fake.storageError = { message: "bucket unavailable" };

  const warning = await SupabaseMaterials.supabaseDeleteFile(material.id, material.storagePath);

  assert.ok(warning?.includes("bucket unavailable"));
  assert.deepEqual(await SupabaseMaterials.supabaseLoadMaterials(), []);
});
