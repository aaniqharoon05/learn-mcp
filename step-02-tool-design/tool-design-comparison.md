# Tool design comparison

The intentionally poor example is `src/bad-tool-example.ts`. It registers a vague `do_thing` tool with no description, an unrestricted `action` string, and an arbitrary `data` object. The model cannot tell which user requests it handles, what fields to provide, or whether it will read or change notes. Its generic “Done.” response gives no useful result or next step.

The production notes tools are easier for a model to select because each has a specific action name and a description that says when to use it. Their Zod schemas constrain inputs and explain valid values, while separate tools distinguish reading, creating, and deleting. Output schemas and structured results make responses predictable; annotations tell the host which operations are read-only or destructive.

Keep the poor example unregistered in the production server. Registering it would expose the ambiguous tool alongside the useful notes tools and undermine the comparison.
