import * as monaco from 'monaco-editor';
import EditorWorker from 'monaco-editor/editor/editor.worker.js?worker';
import JsonWorker from 'monaco-editor/language/json/json.worker.js?worker';
import CssWorker from 'monaco-editor/language/css/css.worker.js?worker';
import HtmlWorker from 'monaco-editor/language/html/html.worker.js?worker';
import TsWorker from 'monaco-editor/language/typescript/ts.worker.js?worker';

/**
 * Monaco 只打包在本地（不依赖 CDN）：桌面端离线可用。
 * worker 用 Vite 的 ?worker 语法打进产物。
 * 注意：此文件会被动态 import，默认不进入主包，只有真正打开 Monaco 时才加载。
 */

interface MonacoEnv {
  getWorker: (moduleId: string, label: string) => Worker;
}

(globalThis as unknown as { MonacoEnvironment: MonacoEnv }).MonacoEnvironment = {
  getWorker(_moduleId: string, label: string) {
    if (label === 'json') return new JsonWorker();
    if (label === 'css' || label === 'scss' || label === 'less') return new CssWorker();
    if (label === 'html' || label === 'handlebars' || label === 'razor') return new HtmlWorker();
    if (label === 'typescript' || label === 'javascript') return new TsWorker();
    return new EditorWorker();
  },
};

export { languageOf, monacoTheme } from './codeLang';
export default monaco;
