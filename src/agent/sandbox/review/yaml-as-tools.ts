/**
 * How the review parses YAML (SEC-01): with merge keys on. lefthook (go yaml.v3), pnpm (js-yaml) and
 * pre-commit (PyYAML) all apply `<<: *anchor`, while the `yaml` package's YAML 1.2 default keeps `<<` as a
 * plain key, so a setting reached through a merge would be one the tool sees and the review does not.
 */
import type { SchemaOptions } from "yaml";

export const YAML_AS_TOOLS: SchemaOptions = { merge: true };
