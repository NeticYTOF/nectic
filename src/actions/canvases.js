import { T, define, resource } from './common.js';

function has(args, key) {
  return Object.prototype.hasOwnProperty.call(args, key);
}

function editBuild(operation, keys = []) {
  return (args) => {
    const change = { operation };
    for (const key of keys) if (has(args, key)) change[key] = args[key];
    return { canvas_id: args.canvas_id, changes: [change] };
  };
}

export const canvases = resource('canvases', [
  define('canvases_create', ['canvases', 'create'], {}, {
    title: T.STRING, document_content: T.OBJECT, channel_id: T.STRING
  }),
  define('canvases_edit_insert_at_start', ['canvases', 'edit'], {
    canvas_id: T.STRING, document_content: T.OBJECT
  }, {}, { build: editBuild('insert_at_start', ['document_content']) }),
  define('canvases_edit_insert_at_end', ['canvases', 'edit'], {
    canvas_id: T.STRING, document_content: T.OBJECT
  }, {}, { build: editBuild('insert_at_end', ['document_content']) }),
  define('canvases_edit_insert_before', ['canvases', 'edit'], {
    canvas_id: T.STRING, section_id: T.STRING, document_content: T.OBJECT
  }, {}, { build: editBuild('insert_before', ['section_id', 'document_content']) }),
  define('canvases_edit_insert_after', ['canvases', 'edit'], {
    canvas_id: T.STRING, section_id: T.STRING, document_content: T.OBJECT
  }, {}, { build: editBuild('insert_after', ['section_id', 'document_content']) }),
  define('canvases_edit_replace', ['canvases', 'edit'], {
    canvas_id: T.STRING, document_content: T.OBJECT
  }, { section_id: T.STRING }, { build: editBuild('replace', ['section_id', 'document_content']) }),
  define('canvases_edit_delete_section', ['canvases', 'edit'], {
    canvas_id: T.STRING, section_id: T.STRING
  }, {}, { build: editBuild('delete', ['section_id']) }),
  define('canvases_edit_rename', ['canvases', 'edit'], {
    canvas_id: T.STRING, title_content: T.OBJECT
  }, {}, { build: editBuild('rename', ['title_content']) }),
  define('canvases_delete', ['canvases', 'delete'], { canvas_id: T.STRING }),
  define('canvases_access_set', ['canvases', 'access', 'set'], {
    canvas_id: T.STRING, access_level: T.STRING, confirm_owner_instruction: T.BOOL
  }, { channel_ids: T.STRING_ARRAY, user_ids: T.STRING_ARRAY }, {
    enum: { access_level: ['read', 'write', 'owner'] },
    custom: (args) => {
      if (has(args, 'channel_ids') === has(args, 'user_ids')) {
        return 'exactly one of channel_ids or user_ids is required';
      }
      if (args.confirm_owner_instruction !== true) {
        return 'confirm_owner_instruction must be true for an access change';
      }
      return null;
    },
    build: (args) => {
      const built = { canvas_id: args.canvas_id, access_level: args.access_level };
      if (has(args, 'channel_ids')) built.channel_ids = args.channel_ids;
      if (has(args, 'user_ids')) built.user_ids = args.user_ids;
      return built;
    }
  }),
  define('canvases_sections_lookup', ['canvases', 'sections', 'lookup'], {
    canvas_id: T.STRING, criteria: T.OBJECT
  })
]);
