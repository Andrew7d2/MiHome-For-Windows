import type { PropertyView } from './types';
import { miotChoiceLabel } from './miot-labels';

/* 仅翻译显示名称。 */
export function choiceLabel(property: PropertyView, description: string): string {
  return miotChoiceLabel(property.name, description, property.service);
}
