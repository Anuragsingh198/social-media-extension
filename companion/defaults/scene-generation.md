Analyze the complete story below and divide it into meaningful narration chunks and visual scenes for a YouTube video.

Title: {{title}}

Story:
{{story}}

Return ONLY valid JSON with this structure:
{"characters":[{"name":"...","appearance":"consistent visual description"}],"style":"visual style","chunks":[{"id":"chunk_001","text":"verbatim consecutive narration from the story","scenes":[{"id":"scene_001","narration":"verbatim consecutive part of this chunk","estimated_seconds":8,"visual_description":"detailed action and setting","flow_prompt":"complete Google Flow video prompt","characters":"appearance of characters present","environment":"setting and lighting","camera":"angle and movement","emotion":"emotional tone","transition":"transition to next scene"}]}]}

Choose the number of chunks and scenes from the story's length, pacing, emotion and visual changes. There is no fixed count. A chunk can contain several scenes. Keep chunks natural for narration and under 5000 characters each. Partition the story verbatim in order across chunks, omitting only Markdown headings and whitespace. Partition each chunk verbatim in order across its scenes. Use unique IDs. Describe each visible character consistently in every relevant prompt. Preserve lighting, locations, props and action across adjacent scenes. Give each scene enough detail to generate its own coherent video clip.

Output strict JSON using straight ASCII double quotes for keys and strings. Escape any double quotes inside narration as \" and line breaks as \n. Do not use typographic quotes as JSON delimiters. Preserve the story wording exactly.
