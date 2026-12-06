/// <reference types="vite/client" />
import react from '/node_modules/react/umd/react.production.min.js?raw';
import dom from '/node_modules/react-dom/umd/react-dom.production.min.js?raw';
import tokens from '../../../tokens.css?raw';
import { compileComponent, reactDocument } from './compile.ts';

export const compileReactPage = (file: string, bytes: Uint8Array) =>
  reactDocument(compileComponent(file, new TextDecoder().decode(bytes)), react, dom, tokens);
