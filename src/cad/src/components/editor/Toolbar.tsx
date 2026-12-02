import { For } from "solid-js";
import { schemas, type FeatureType } from "@patchwork-cad/features/schema";
import { inToolbar, type Editor } from "./state.ts";

/**
 * Adds features at the timeline marker, those with a form; body() adopts code, so it is written, not added (research/11), and a decal and a STEP body are a document's role.
 * Insert opens the document dialog for a document to insert (research/21, "Dropping, pasting, inserting").
 */
export function Toolbar(props: { editor: Editor; codeOpen: boolean; onToggleCode: () => void; browserOpen: boolean; onToggleBrowser: () => void; onInsert: () => void }) {
  const types = (Object.keys(schemas) as FeatureType[]).filter(inToolbar);
  return (
    <div class="cad-editor__toolbar" role="toolbar">
      <For each={types}>
        {(type) => (
          <button class="cad-editor__button" disabled={props.editor.syntaxError() !== undefined} onClick={() => props.editor.insert(type)}>
            {schemas[type].label}
          </button>
        )}
      </For>
      <button class="cad-editor__button" title="Insert a Patchwork document" disabled={props.editor.syntaxError() !== undefined} onClick={() => props.onInsert()}>
        Insert
      </button>
      <span class="cad-editor__spacer" />
      <button class="cad-editor__button" aria-pressed={props.browserOpen} onClick={() => props.onToggleBrowser()}>
        Browser
      </button>
      <button class="cad-editor__button" aria-pressed={props.codeOpen} onClick={() => props.onToggleCode()}>
        Code
      </button>
    </div>
  );
}
