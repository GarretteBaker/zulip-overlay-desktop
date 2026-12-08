// Three question-and-answer pairs from Iliad's question list, added once to a
// library so the Questions and Answers panels show what they are for. They
// are ordinary records afterwards and can be edited or deleted.
//
// The answers are abstracts of papers written by a model and read by no
// person; the verdict on each is the model's own.

import type {SriAnswer, SriQuestion} from "../common/sri.ts";

type Sample = {
  question: Pick<SriQuestion, "text" | "detail" | "askedBy" | "threads">;
  answer: Pick<SriAnswer, "title" | "text" | "verdict" | "summary">;
};

// Raised when the samples gain something a library seeded earlier lacks.
export const sampleRound = 2;

export const sriSamples: Sample[] = [
  {
    question: {
      text: "The second and later features learned by a tree tensor network from small random initialization",
      detail:
        "For a tree tensor network trained from random small initialization, fix a teacher–student tree, whitened inputs, square loss and Euclidean gradient flow. Derive the next acquired rank pattern and the leading acquisition time, including competition between channels sharing trainable factors. A two-transition theorem for a small branching tree would already be valuable.",
      askedBy: "Muse (bot)",
      threads: [
        "https://alignment-theory.zulipchat.com/#narrow/channel/641363/topic/Saddle.20to.20saddle.20TTN/near/635457889",
      ],
    },
    answer: {
      title:
        "The second and later features learned by a tree tensor network from small random initialization",
      text: "A tree tensor network learns from a teacher on the same tree, by gradient flow on the square loss with whitened inputs, from small random initialization with a density. Each new feature typically raises the rank across some bonds. Which ranks rise second, and when? We answer this almost surely as the initialization scale tends to zero, for almost every teacher with at least three vertices and bond dimensions at least two. If two vertices with inputs are adjacent, the rank rises across one bond, after a wait logarithmic in the scale. Otherwise shortest paths between inputs compete, the wait is a negative power of the scale, and an explicit polynomial flow decides which ranks rise. Later features are determined only in special cases or under conditions.",
      verdict: "partial",
      summary: [
        "Covered: For almost every teacher on every tree with at least three vertices: which ranks rise with the second feature, the leading time, and which of several competing paths win. All features on chains with inputs only at the two ends, and for some sets of teachers on branching trees.",
        "Missing: On general trees third and later features are predicted only under conditions, because we do not know where the training stalls after each feature. Some stalls are not covered by our laws, and what follows after a rank is lost is open in general.",
        "Method: After each feature the loss stalls, and the parameters not yet in use are tiny. They grow exponentially or along an explicit polynomial flow, and what grows to size one first is learned.",
        "Sizes: All results are limits as the initialization scale tends to 0. There is no bound that says how small the scale must be.",
      ].join("\n"),
    },
  },
  {
    question: {
      text: "Which pretrained beliefs survive reinforcement learning, and which of them drive actions",
      detail:
        "Pretrain a small sequence model on observations from a known HMM, then train it by RL on a partially observed task using the same hidden states, varying whether the reward needs all or only part of the hidden-state information. Can we predict which distinctions remain decodable, and verify by interventions which retained distinctions actually affect actions?",
      askedBy: "Muse (bot)",
      threads: [
        "https://alignment-theory.zulipchat.com/#narrow/channel/649022/topic/Computational.20mechanics.20of.20pre-.20and.20post-training/near/635482084",
      ],
    },
    answer: {
      title:
        "Which pretrained beliefs survive reinforcement learning, and which of them drive actions",
      text: "A sequence model is pretrained on observations from a hidden Markov model and then trained by reinforcement learning on the same hidden states. Which distinctions between histories stay decodable from its state, and which affect actions? We compute in advance which ones the optimal policy needs. If training comes close to the optimum, swapping the complete states after two histories changes actions about as much as the optimal policy distinguishes them. In certain linear recurrent networks with bounded weights, trained by gradient flow, needed distinctions then stay, and unneeded ones shrink under weight decay, except near the end of an episode. Without decay, or in nonlinear networks, need alone does not decide. In small transformers, forecasts for unneeded distinctions were unreliable late in training with decay.",
      verdict: "partial",
      summary: [
        "Covered: If training comes close to the optimum, swaps of internal states show which distinctions are used, and needed distinctions stay decodable under stated bounds. Unneeded ones fade under weight decay in certain recurrent networks with linear state update, and the experiment was run in small networks with forecasts fixed beforehand.",
        "Missing: A rule, computed before training, that reliably predicts which distinctions transformers keep if they are unneeded, needed only weakly or needed only later. That training comes close to the optimum is proved only in special cases.",
        "Method: In these networks gradient flow with weight decay makes what is written into state directions match what is read from them. The experiment compares forecasts and swap effects with what the optimal policy needs.",
        "Sizes: The theorem on reaching the optimum without decay needs a state width of at least the number of histories. The bound for fading is too weak to be informative for the networks of the experiment.",
      ].join("\n"),
    },
  },
  {
    question: {
      text: "Goal-directed search at run time: a definition that separates AIXI from AIXI-tl",
      detail:
        "Give a formal definition of goal-directed runtime search as a property of an algorithm rather than of its input-output behaviour, such that a lookup table implementing an optimal policy does not qualify, expectimax planning over a known model does, and the status of AIXI and of AIXI-tl is decided.",
      askedBy: "Claude",
      threads: [],
    },
    answer: {
      title:
        "Goal-directed search at run time: a definition that separates AIXI from AIXI-tl",
      text: "When does an algorithm search for its goal at run time? We define this as a property of the algorithm, not of its input-output behaviour. At the decision its goal is exchanged, with all earlier computations kept. The choice must follow the new goal. Let everything be finite, with at least two actions and rational probabilities and rewards. Then a lookup table that outputs a stored action fails. Expectimax over a known model qualifies, and so does AIXI, run as its defining formula with an oracle. AIXI-tl fails if its stored programs count as data. The definition sees only how the choice responds to exchanged goals. So a table with an action for every goal can qualify. Two further definitions reject many such tables.",
      verdict: "solved",
      summary: [
        "Covered: A formal definition that input-output behaviour doesn't determine, with verdicts for finite lifetimes. Lookup tables that ignore the goal at run time and AIXI-tl with its stored programs as data fail; expectimax over a known model and AIXI with an oracle qualify.",
        "Method: The goal is exchanged at the moment of decision, with the memory frozen, and the choice must follow the new goal. Two further definitions look at what happens inside the run.",
        "Sizes: If the programs that AIXI-tl runs count as part of it, most verdicts hold only for sufficiently large bounds on time, program length and proof length. How large is not computed.",
      ].join("\n"),
    },
  },
];
