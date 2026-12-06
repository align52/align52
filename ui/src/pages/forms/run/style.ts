import tokens from '../../../tokens.css?raw';
import output from '../../../kit/code-output.css?raw';

export const styleRunStill = (markup: string) => '<style>' + tokens + output + '</style>' + markup;
