// Smoke test in a real VS Code: the extension activates, registers what package.json declares,
// and its view and commands run without throwing.
import * as assert from 'assert';
import * as vscode from 'vscode';

const ID = 'giardino.giardino-rosa';

describe('Giardino Rosa', () => {
  let ext: vscode.Extension<unknown>;

  before(async () => {
    const found = vscode.extensions.getExtension(ID);
    assert.ok(found, `extension ${ID} is not loaded`);
    ext = found;
    await ext.activate();
  });

  it('activates', () => {
    assert.strictEqual(ext.isActive, true);
  });

  it('registers every command that package.json declares', async () => {
    const declared: string[] = ext.packageJSON.contributes.commands.map((c: { command: string }) => c.command);
    const registered = new Set(await vscode.commands.getCommands(true));
    const missing = declared.filter((c) => !registered.has(c));
    assert.deepStrictEqual(missing, []);
  });

  it('opens the sessions view', async () => {
    await vscode.commands.executeCommand('giardinoRosa.sessions.focus');
  });

  it('refreshes with no sessions', async () => {
    await vscode.commands.executeCommand('giardinoRosa.refresh');
  });
});
