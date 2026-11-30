// Outside GNOME Shell, open the same dconf-backed schema used by preferences.
// Compile the checkout schema with glib-compile-schemas schemas before use.
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import {CodexSource} from '../lib/codexSource.js';
import {AgySource} from '../lib/agySource.js';
import {CopilotSource} from '../lib/copilotSource.js';
import {MistralSource} from '../lib/mistralSource.js';
import {ClaudeSource} from '../lib/claudeSource.js';

const [filename] = GLib.filename_from_uri(import.meta.url);
const extensionPath = GLib.path_get_dirname(GLib.path_get_dirname(filename));
const schemaDir = GLib.build_filenamev([extensionPath, 'schemas']);
const schemaSource = Gio.SettingsSchemaSource.new_from_directory(schemaDir, null, false);
const schema = schemaSource.lookup('org.gnome.shell.extensions.llm-usage', false);
if (!schema || !schema.has_key('antigravity-auto-refresh'))
    throw new Error('Compile the checkout schema with glib-compile-schemas schemas');
export const settings = new Gio.Settings({settings_schema: schema});

/**
 * Builds the sources for the enabled providers. `include` lets a caller with
 * extra knowledge skip one without disabling it: the T3 bridge knows whether
 * Antigravity has a live session, this module cannot.
 */
export function sourcesForRefresh({include = () => true} = {}) {
    const proxyUrl = settings.get_string('proxy-url').trim();
    const options = {proxyUrl, settings, extensionPath};
    const types = {codex: CodexSource, antigravity: AgySource, copilot: CopilotSource,
        mistral: MistralSource, claude: ClaudeSource};
    return Object.entries(types)
        .filter(([id]) => settings.get_boolean(`provider-${id}-enabled`))
        .filter(([id]) => include(id))
        .map(([id, Source]) => ({id, source: new Source(options)}));
}
