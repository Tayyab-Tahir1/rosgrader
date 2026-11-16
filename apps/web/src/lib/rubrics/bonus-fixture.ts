import { type Rubric, withDerivedKeys } from "./model";

/**
 * S53 test fixture shaped like the Task 6.x sheets (synthetic wording): a 100-point compulsory part, a "[Bonus]" question
 * worth 10, a comment field imported without its role ("Comments: reasons for losing points or else") and a teacher
 * comment that has its role.
 */
export function bonusSheet(): Rubric {
  return withDerivedKeys({
    id: "bonus-demo",
    title: "Task 9.9 grading (synthetic)",
    description: "",
    version: 1,
    status: "published",
    source: "native",
    sections: [
      {
        id: "s-grading",
        title: "5 Grading",
        items: [
          {
            id: "i-grid",
            type: "grid",
            title: "Criteria",
            columns: [
              { id: "c-yes", label: "Yes" },
              { id: "c-no", label: "No" },
            ],
            rows: [
              { id: "r-1", label: "The node starts", key: "", keyNorm: "", required: true, points: { "c-yes": 60, "c-no": 0 } },
              { id: "r-2", label: "The plot is correct", key: "", keyNorm: "", required: true, points: { "c-yes": 40, "c-no": 0 } },
            ],
          },
          {
            id: "i-bonus",
            type: "single_choice",
            title: "[Bonus] The image shows the full trajectory",
            key: "",
            keyNorm: "",
            required: false,
            options: [
              { id: "o-yes", label: "Yes", points: 10 },
              { id: "o-no", label: "No", points: 0 },
            ],
          },
          { id: "i-comment", type: "long_text", title: "Comments: reasons for losing points or else", key: "", keyNorm: "", required: true },
          { id: "i-teachers", type: "long_text", title: "Comments to the teachers, if any", key: "", keyNorm: "", required: false, role: "teacher_comment" },
        ],
      },
    ],
  });
}
