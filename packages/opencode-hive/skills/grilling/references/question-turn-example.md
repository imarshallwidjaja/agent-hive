# Question turn example

This example shows the shape of one question turn from `SKILL.md`. It adds method, not authority: it changes no rule there and grants no tool, experiment, or follow-on action.

The example is illustrative. The subject, the answer, and every platform fact in it are assumed for the example; in a real run each comes from the operator or from evidence you checked. Assume the team already confirmed that its desktop targets have a system secret store and that its CI runners do not.

The previous question asked which platforms a command-line tool must support, and the operator answered "macOS and Linux only". The reply text before the next question call:

> That takes Windows off the table, so we don't need Credential Manager support. On the desktops you named, tokens can go in the system secret store. What's left is the CI runner, which has no secret store, so the next decision is how the tool gets a token there at all.
>
> One option is to read the token from an environment variable that the CI job supplies. Nothing is written to disk by the tool, and CI systems already have a way to deliver secrets to jobs. The cost moves outside the tool: every CI setup has to provision, scope, and rotate that token itself, and a misconfigured job can print it into a build log, which the tool cannot prevent. The other option is an encrypted file the tool writes on first login. Login then works the same everywhere, but we would own the encryption and its key, and that key has to live on the same runner, which gives back much of the protection. I recommend the environment variable, because its cost is a setup step CI teams already perform for their other secrets, while the file would leave us maintaining key handling that protects little.

The question call then asks one question, "How should the tool get a token on machines without a system secret store?", with the two options and the recommendation as short labels that summarize the reply text above.
