import type { Flow } from "../types/chat";

/** Welcome and navigation entry points. Selecting one sends its example as a normal prompt. */
export const FLOWS: readonly Flow[] = [
  {
    id: "sanity",
    label: "Sanity checks",
    description: "Review recent test runs and results for a quick health check.",
    example: "Help me run a sanity check: show the most recent test runs and their results for my project.",
  },
  {
    id: "functional",
    label: "Functional tests",
    description: "Draft test cases from a user story and its acceptance criteria.",
    example: "Draft functional test cases for a user story in my project.",
  },
  {
    id: "regression",
    label: "Regression",
    description: "Find Test Plans and suites to plan a regression pass.",
    example: "Help me plan a regression pass: list the Test Plans and Test Suites in my project.",
  },
  {
    id: "manual",
    label: "User manuals",
    description: "Turn test cases into step-by-step user guidance.",
    example: "Write a short user manual section based on the test cases in a Test Suite.",
  },
  {
    id: "storyboard",
    label: "How-to storyboards",
    description: "Outline a how-to storyboard from a user story (text only).",
    example: "Outline a how-to storyboard, as text, for a user story in my project.",
  },
  {
    id: "report",
    label: "Reports",
    description: "Summarize real test results from Azure DevOps.",
    example: "Summarize the test results for a Test Plan in my project.",
  },
];
