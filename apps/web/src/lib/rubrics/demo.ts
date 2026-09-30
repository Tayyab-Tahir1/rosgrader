import { type Rubric, withDerivedKeys } from "./model";

/**
 * Synthetic demo rubric for the /mockup pages, the component tests and the e2e flow. Invented content in the
 * style of the IAS0220 sheets; the media ids are the sha256 of the files in `fixtures/media/`.
 */
export const DEMO_IMAGE_SHA = "c2ea0e5a0b8d8bd20bce07d0f0dcd4ca81ba9aec1b09cd5a64b1fd8e89a1b5b8";
export const DEMO_VIDEO_SHA = "4d7cbd0b35d1b8bd9ba69ad4cf8fb4e87ffa4b4d11d9f1d11ad2ab0f67e07e8a";

const yesAlmostNo = [
  { id: "c-yes", label: "Yes" },
  { id: "c-almost", label: "Almost, with slight error" },
  { id: "c-no", label: "No" },
];
const yesNo = [
  { id: "c-yes", label: "Yes" },
  { id: "c-no", label: "No" },
];

function penalty(weight: number, cols: { id: string }[]): Record<string, number> {
  // Import default: the first column earns everything, the last loses the full penalty.
  return Object.fromEntries(cols.map((c, i) => [c.id, cols.length < 2 ? 0 : weight * (i / (cols.length - 1))]));
}

const base: Rubric = {
  id: "demo-wheel-rig",
  title: "Task 3.1 · Differential-drive robot (demo)",
  description: "Synthetic grading sheet for the demo pages — the same item types the real IAS0220 sheets use.",
  version: 1,
  status: "published",
  source: "native",
  sections: [
    {
      id: "s-who",
      title: "Who is grading",
      items: [
        { id: "i-grader", type: "short_text", title: "Code of the student grading (your student code)", key: "", keyNorm: "", required: true, role: "grader_code" },
        { id: "i-student", type: "short_text", title: "Code of the student to grade", key: "", keyNorm: "", required: true, role: "student_code" },
      ],
    },
    {
      id: "s-structure",
      title: "Criterion 1. Package structure",
      description: "Unzip into ros2_ws/src, run colcon build, then source install/setup.bash.",
      items: [
        {
          id: "i-structure",
          type: "grid",
          title: "Criterion 1. Package structure",
          columns: yesAlmostNo,
          rows: [
            { id: "r-folder", label: "The package folder is named ias0220_xxxxxx", key: "", keyNorm: "", required: true, points: penalty(-3, yesAlmostNo) },
            { id: "r-urdf", label: "The robot description is in urdf/robot.urdf.xacro", key: "", keyNorm: "", required: true, points: penalty(-2, yesAlmostNo) },
            { id: "r-clean", label: "There are only desired files", key: "", keyNorm: "", required: true, points: penalty(-2, yesAlmostNo) },
          ],
        },
      ],
    },
    {
      id: "s-dimensions",
      title: "Criterion 2. Dimensions",
      items: [
        { id: "i-dim-text", type: "text_block", title: "Measure the wheel spacing and the wheel diameter in RViz.", description: "Spacing is centre-to-centre along the axle. A difference of 1 cm or less counts as correct." },
        {
          id: "i-dim-img",
          type: "media_block",
          title: "Reference drawing",
          media: [{ id: "m-drawing", kind: "image", mediaId: DEMO_IMAGE_SHA, alt: "Top view of the robot: wheel spacing 0.35 m between wheel centres, wheel diameter 0.10 m", caption: "Reference: spacing 0.35 m · diameter 0.10 m" }],
        },
        {
          id: "i-dims",
          type: "grid",
          title: "Criterion 2. Dimensions",
          columns: yesNo,
          rows: [
            { id: "r-spacing", label: "Wheel spacing is 0.35 m", key: "", keyNorm: "", required: true, points: { "c-yes": 3, "c-no": 0 } },
            { id: "r-diameter", label: "Wheel diameter is 0.10 m", key: "", keyNorm: "", required: true, points: { "c-yes": 3, "c-no": 0 } },
          ],
        },
      ],
    },
    {
      id: "s-motion",
      title: "Criterion 3. Motion",
      items: [
        {
          id: "i-video",
          type: "media_block",
          title: "What correct motion looks like",
          media: [{ id: "m-motion", kind: "video", mediaId: DEMO_VIDEO_SHA, alt: "Short clip: the robot drives forward, then turns in place", caption: "2 s reference clip" }],
        },
        {
          id: "i-joints",
          type: "single_choice",
          title: "Criterion 3. Joints: both wheels are continuous around the axle",
          key: "",
          keyNorm: "",
          required: true,
          options: [
            { id: "o-all", label: "All correct", points: 0 },
            { id: "o-1", label: "1 mistake", points: -1 },
            { id: "o-2", label: "2-3 mistakes", points: -2 },
            { id: "o-4", label: "4-6 mistakes", points: -4 },
          ],
        },
        {
          id: "i-extras",
          type: "multi_choice",
          title: "Bonus: extra features present",
          key: "",
          keyNorm: "",
          required: false,
          options: [
            { id: "o-caster", label: "Caster wheel", points: 1 },
            { id: "o-sensor", label: "Lidar link", points: 1 },
            { id: "o-colour", label: "Coloured materials", points: 0.5 },
          ],
        },
        {
          id: "i-markers",
          type: "dropdown",
          title: "Visual markers on wheels",
          key: "",
          keyNorm: "",
          required: true,
          options: [
            { id: "o-both", label: "On both wheels", points: 0 },
            { id: "o-one", label: "On one wheel", points: -1 },
            { id: "o-none", label: "None", points: -2 },
          ],
        },
      ],
    },
    {
      id: "s-comments",
      title: "Comments",
      items: [
        { id: "i-c-student", type: "long_text", title: "Comments to the student: reasons for losing points, congratulations if deserved", key: "", keyNorm: "", required: true, role: "student_comment" },
        { id: "i-c-teacher", type: "long_text", title: "Comments to the teachers", key: "", keyNorm: "", required: false, role: "teacher_comment" },
      ],
    },
  ],
};

export const DEMO_RUBRIC: Rubric = withDerivedKeys(base);
