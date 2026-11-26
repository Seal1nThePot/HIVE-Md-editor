import type {Mode} from '../../shared/core';
import type {ReferenceSource} from './referenceSources';

export type InputBasisRequest={messages:{role:string;content:string}[];mode:Mode;node:string;scope:string;file:string;demo?:boolean;referenceDetails?:{sources?:ReferenceSource[];files?:{path:string;source:string;characters:number;truncated?:boolean}[];warnings?:string[]};reasoningEffort?:string;model?:string};
