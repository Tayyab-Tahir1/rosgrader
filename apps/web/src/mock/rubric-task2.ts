/**
 * Task 2 rubric in parsed form, transcribed from fixtures/forms/task-2.json (the public Google Form
 * structure) for the static mockup. S2 builds the real FB_PUBLIC_LOAD_DATA_ parser.
 */
export type RubricSection =
  | { kind: "grid"; title: string; rows: { text: string; options: string[] }[] }
  | { kind: "choice"; title: string; options: string[] }
  | { kind: "paragraph"; title: string }
  | { kind: "short"; title: string };

export const TASK2_RUBRIC: RubricSection[] = [
  {
    "kind": "short",
    "title": "Code of the student grading (your student code)"
  },
  {
    "kind": "short",
    "title": "Code of the student to grade"
  },
  {
    "kind": "grid",
    "title": "Criterion 1. General respect of the structure",
    "rows": [
      {
        "text": "Nodes are in the ias02220_xxxxxx/ias0220_xxxxxx or ias02220_xxxxxx/src folder",
        "options": [
          "Yes",
          "Almost, with slight error",
          "No"
        ]
      },
      {
        "text": "One of the nodes is called \"random_walker.py\"",
        "options": [
          "Yes",
          "Almost, with slight error",
          "No"
        ]
      },
      {
        "text": "One of the nodes is called \"position_calculator.py\"",
        "options": [
          "Yes",
          "Almost, with slight error",
          "No"
        ]
      },
      {
        "text": "There are only desired files",
        "options": [
          "Yes",
          "Almost, with slight error",
          "No"
        ]
      },
      {
        "text": "Screenshots are in /data",
        "options": [
          "Yes",
          "Almost, with slight error",
          "No"
        ]
      }
    ]
  },
  {
    "kind": "grid",
    "title": "Criterion 2. The script  \"random_walker.py\"",
    "rows": [
      {
        "text": "Creates a node called \"walker\"",
        "options": [
          "Yes",
          "No"
        ]
      },
      {
        "text": "Publishes to the topic \"/velocity\"",
        "options": [
          "Yes",
          "No"
        ]
      },
      {
        "text": "Messages on \"/velocity\" are published at a frequency of 2 Hz",
        "options": [
          "Yes",
          "No"
        ]
      },
      {
        "text": "Messages on the \"/velocity\" topic are of type \"geometry_msgs/Vector3\"",
        "options": [
          "Yes",
          "No"
        ]
      },
      {
        "text": "In each call, random values in {-1, 0, 1} are given to x, and to y.",
        "options": [
          "Yes",
          "No"
        ]
      },
      {
        "text": "Messages of the topic \"/velocity\" are displayed on the terminal",
        "options": [
          "Yes",
          "No"
        ]
      },
      {
        "text": "The node publishes to a topic called \"/name_and_time\"",
        "options": [
          "Yes",
          "No"
        ]
      },
      {
        "text": "Messages on \"/name_and_time\" get published at 2Hz",
        "options": [
          "Yes",
          "No"
        ]
      },
      {
        "text": "Messages on the \"/name_and_time\" topic are of type  \"std_msgs/String\"",
        "options": [
          "Yes",
          "No"
        ]
      },
      {
        "text": "In each call, the message in the \"/name_and_time\" topic contains the student number, a comma, and the updated timestamp: for  example: \"189900,1658934904.86\".",
        "options": [
          "Yes",
          "No"
        ]
      },
      {
        "text": "Messages of the topic \"/name_and_time\" are displayed on the terminal",
        "options": [
          "Yes",
          "No"
        ]
      }
    ]
  },
  {
    "kind": "grid",
    "title": "Criterion 3. The script \"position_calculator.py\"",
    "rows": [
      {
        "text": "Creates a node called \"position_calculator\"",
        "options": [
          "Yes",
          "No"
        ]
      },
      {
        "text": "Subscribes to the topic \"/name_and_time\"",
        "options": [
          "Yes",
          "No"
        ]
      },
      {
        "text": "Splits the messages from \"/name_and_time\" and  displays on the terminal \"Student 189900 contacted me, and told me that current time is: 1658934904.86\" with updated values",
        "options": [
          "Yes",
          "No"
        ]
      },
      {
        "text": "Subscribes to the topic \"/velocity\"",
        "options": [
          "Yes",
          "No"
        ]
      },
      {
        "text": "Computes the displacement between 2 messages (velocity * time)",
        "options": [
          "Yes",
          "No"
        ]
      },
      {
        "text": "Computes the new position of the walker (adds the displacement to the previously known position)",
        "options": [
          "Yes",
          "No"
        ]
      },
      {
        "text": "Stores the position in a \"geometry_msgs/Pose\" message",
        "options": [
          "Yes",
          "No"
        ]
      },
      {
        "text": "Displays the position on the terminal",
        "options": [
          "Yes",
          "No"
        ]
      }
    ]
  },
  {
    "kind": "grid",
    "title": "Criterion 4.  The node \"position_calculator\" subscribes to the two topics published by the \"walker\" node , and rqt_graph_screenshot_task3_part1.png shows the correct graph. The graph doesn't have to be identical, e.g., if they haven't ticked the box where topics are in the rectangles it is still correct. Also if they submit one screenshot with all the information, rqt_graph and terminals, it is still correct.",
    "rows": [
      {
        "text": "The Odometer node subscribes to both topics published by wlker node.",
        "options": [
          "Yes",
          "No"
        ]
      },
      {
        "text": "rqt_graph_screenshot_task3_part1.png is here and shows a graph (doesn't have to be correct as the correctness is verified with the line above)",
        "options": [
          "Yes",
          "No"
        ]
      }
    ]
  },
  {
    "kind": "choice",
    "title": "Criterion 5. terminals_screenshot_task3_part1.png",
    "options": [
      "Shows the correct graph",
      "Has any issue (doesn't exist or is incorrect)"
    ]
  },
  {
    "kind": "grid",
    "title": "Criterion 6. Bonus task: The node position_calculator:",
    "rows": [
      {
        "text": "Publishes to the topic \"/walker_path\"",
        "options": [
          "Yes",
          "No"
        ]
      },
      {
        "text": "The message type on /walker_path is \"visualization_msgs/Marker\"",
        "options": [
          "Yes",
          "No"
        ]
      },
      {
        "text": "There is a screenshot in /data named bonus_screenshot_task3_part1.png and showing the 4 correct windows (see picture above)",
        "options": [
          "Yes",
          "No"
        ]
      }
    ]
  },
  {
    "kind": "paragraph",
    "title": "Comments to the student: Reasons for losing points or congratulations if everything is correct"
  },
  {
    "kind": "paragraph",
    "title": "Comments to the teachers if any (suggestions for improving the grading sheet, comments about the grading of the student...)"
  }
];
