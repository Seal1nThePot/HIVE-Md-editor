import type { SubmittedAnnotation } from '../annotations/annotations';
import type {ChatAttachment} from './chatAttachments';

export type ChatAnnotationBatch = {
    instruction: string;
    items: readonly SubmittedAnnotation[];
};

export type ChatMessageDetails = {
    documentFile?: string;
    annotationBatch?: ChatAnnotationBatch;
    turnId?:string;
    draft?:{attachments:readonly ChatAttachment[]};
};

export type Message = ChatMessageDetails & {
    id: string;
    role: "user" | "assistant" | "system";
    content: string;
};
