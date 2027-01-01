These photos are isolated Playwright fixtures for YuNet face-detection
testing; they are not shipped in the app UI or production build. Their source
licenses cover the photographs, not necessarily every personality or privacy
right of the people shown. Do not reuse them for advertising or promotion
without obtaining any additional required permissions. The fishmonger image's
Commons page specifically flags personality rights.

The benchmark resizes each photo into a 512x512 canvas in memory. It applies
no persistent image edits. The Franz Abt portrait also has in-memory low-light,
lower-face-occlusion, and combined conditions. Face boxes below are approximate
visible-face annotations in each committed fixture's pixel coordinates (x, y,
width, height).

A sample is a hit when one detection reaches IoU >= 0.5 with the annotated
face. `unmatchedDetections` counts other output boxes; on these single-face
photos it includes possible false detections and boxes that miss the IoU
threshold, so it is a benchmark signal rather than a standalone precision
score.

Fishmonger at a Maracaibo street market
Author: Wilfredo Rodríguez (Wilfredor)
License: CC0 1.0; this is a resized Commons preview.
Source: https://commons.wikimedia.org/wiki/File:Fishmonger_smiling,_Maracaibo_street_market,_Venezuela.jpg
SHA-256: be36221b355e3afa614e2d0481d3b3f0a5016bef35acd2724cfa85691f9572c1
Face box: 335, 110, 285, 300

Candid Portrait (29710819)
Author: Sascha Kohlmann
License: CC BY-SA 3.0 Unported; resized from the Commons preview and retained
under the same license.
Source: https://commons.wikimedia.org/wiki/File:Candid_Portrait_(29710819).jpeg
SHA-256: 9bbae76c69928488c35b3b1753b4d2d245209af523f2f838abcecb478726c3e9
Face box: 508, 124, 270, 296

Environmental portrait
Author: Whoisbraks
License: CC0 1.0; this is a resized Commons preview.
Source: https://commons.wikimedia.org/wiki/File:Environmental_portrait.jpg
SHA-256: c41fa22511bb62991f66ad7dae18ce02c11ef2dea55d124d9269c944cb3ccc69
Face box: 235, 248, 90, 140

Natural-light close-up portrait
Author: Scott James Reeves
License: CC0 1.0.
Source: https://commons.wikimedia.org/wiki/File:Scott_James_Reeves_in_a_close-up_portrait,_showcasing_a_relaxed_expression_and_natural_outdoor_lighting.jpg
SHA-256: 62406ce2cc5f47f8bfbb24f08c6ed6369e2e777a7d5bf6bda557109077ae20a6
Face box: 47, 41, 274, 342

Portrait with glasses
Author: AmritKashyap47
License: CC0 1.0; this is a resized Commons preview.
Source: https://commons.wikimedia.org/wiki/File:Amrit_Kashyap.jpg
SHA-256: 6665f228d77cd51ce81cbc5a64cc407812a64b8350a0e478a70a590f6a1a45ce
Face box: 153, 105, 215, 300

Elderly Man; Full Face (MET 37.14.52)
Authors: Albert Southworth and Josiah Johnson Hawes (Southworth & Hawes)
License: CC0 1.0; this is a resized Commons preview.
Source: https://commons.wikimedia.org/wiki/File:-Elderly_Man;_Full_Face-_MET_37.14.52.jpg
SHA-256: fa6043e92d49e2f997a8b349610327768a41d3dcf672699e8a286f9dacb9d3b3
Face box: 153, 111, 180, 226

Franz Abt profile portrait
Author: Unknown; Commons identifies this as a 19th-century photograph.
License: Public domain; Commons marks it free of known copyright restrictions.
Source: https://commons.wikimedia.org/wiki/File:Franz_Abt.JPEG
SHA-256: 22c9e620cf12f503dd711c9e2357dc617cd1c8096348aad1c314ffe4665bb1ce
Face box: 70, 42, 142, 176

License links:
CC0 1.0: https://creativecommons.org/publicdomain/zero/1.0/
CC BY-SA 3.0: https://creativecommons.org/licenses/by-sa/3.0/
Public Domain Mark 1.0: https://creativecommons.org/publicdomain/mark/1.0/
