import { registerCase } from './helpers/actions.js';

const doc = { type: 'markdown', markdown: '# Plan' };
const title = { type: 'markdown', markdown: 'New title' };
const cases = [
  { action: 'canvases_create', path: ['canvases', 'create'], args: { title: 'Plan' } },
  {
    action: 'canvases_edit_insert_at_start', path: ['canvases', 'edit'],
    args: { canvas_id: 'F1', document_content: doc },
    expected: { canvas_id: 'F1', changes: [{ operation: 'insert_at_start', document_content: doc }] }
  },
  {
    action: 'canvases_edit_insert_at_end', path: ['canvases', 'edit'],
    args: { canvas_id: 'F1', document_content: doc },
    expected: { canvas_id: 'F1', changes: [{ operation: 'insert_at_end', document_content: doc }] }
  },
  {
    action: 'canvases_edit_insert_before', path: ['canvases', 'edit'],
    args: { canvas_id: 'F1', section_id: 'S1', document_content: doc },
    expected: { canvas_id: 'F1', changes: [{ operation: 'insert_before', section_id: 'S1', document_content: doc }] }
  },
  {
    action: 'canvases_edit_insert_after', path: ['canvases', 'edit'],
    args: { canvas_id: 'F1', section_id: 'S1', document_content: doc },
    expected: { canvas_id: 'F1', changes: [{ operation: 'insert_after', section_id: 'S1', document_content: doc }] }
  },
  {
    action: 'canvases_edit_replace', path: ['canvases', 'edit'],
    args: { canvas_id: 'F1', section_id: 'S1', document_content: doc },
    expected: { canvas_id: 'F1', changes: [{ operation: 'replace', section_id: 'S1', document_content: doc }] }
  },
  {
    action: 'canvases_edit_delete_section', path: ['canvases', 'edit'],
    args: { canvas_id: 'F1', section_id: 'S1' },
    expected: { canvas_id: 'F1', changes: [{ operation: 'delete', section_id: 'S1' }] }
  },
  {
    action: 'canvases_edit_rename', path: ['canvases', 'edit'],
    args: { canvas_id: 'F1', title_content: title },
    expected: { canvas_id: 'F1', changes: [{ operation: 'rename', title_content: title }] }
  },
  { action: 'canvases_delete', path: ['canvases', 'delete'], args: { canvas_id: 'F1' } },
  {
    action: 'canvases_access_set', path: ['canvases', 'access', 'set'],
    args: { canvas_id: 'F1', access_level: 'write', channel_ids: ['C1'], confirm_owner_instruction: true },
    expected: { canvas_id: 'F1', access_level: 'write', channel_ids: ['C1'] }
  },
  {
    action: 'canvases_sections_lookup', path: ['canvases', 'sections', 'lookup'],
    args: { canvas_id: 'F1', criteria: { section_types: ['h1'] } }
  }
];

for (const item of cases) registerCase(item);
